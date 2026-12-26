#include "game_shader.hpp"
#include <d3d11shader.h>
#include <d3dcompiler.h>
#include <glm/gtc/type_ptr.hpp>
#include <wrl/client.h>
#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <map>
#include <stdexcept>
#include <string_view>
#include <vector>

namespace av::render::game_shader {
namespace {
using Microsoft::WRL::ComPtr;
using nlohmann::json;
void require(HRESULT hr, const char* action) {
    if (FAILED(hr)) throw std::runtime_error(std::string(action) + " (" + std::to_string(hr) + ")");
}
glm::mat4 to_game(const glm::mat4& view_to_world)
{
    glm::mat4 turn{0.f};
    turn[0][0] = turn[1][2] = turn[2][1] = 100.f;
    turn[3][3] = 1.f;
    glm::mat4 world = view_to_world;
    world[3] = {0, 0, 0, 1}; // the camera is the origin
    return turn * world;
}

struct FrameConstants {
    glm::mat4 projection;
    glm::mat4 to_world;
    glm::vec4 gradient;
};

constexpr char vertex_head[] = R"HLSL(
cbuffer Bones : register(b10) { float4x4 bones[256]; };
cbuffer Frame : register(b0) {
    float4x4 projection;
    float4x4 toWorld;
    float4 gradient; // the third value beside the uv: a place along the resting model
};
struct Vertex {
    float3 p : POSITION;
    float3 n : NORMAL;
    float2 uv : TEXCOORD;
    uint4 joints : BLENDINDICES;
    float4 weights : BLENDWEIGHT;
    float4 tangent : TANGENT;
};
)HLSL";

constexpr char vertex_body[] = R"HLSL(
Out main(Vertex v) {
    float4x4 skin = bones[v.joints.x] * v.weights.x + bones[v.joints.y] * v.weights.y
        + bones[v.joints.z] * v.weights.z + bones[v.joints.w] * v.weights.w;
    float3x3 turn = mul((float3x3)toWorld, (float3x3)skin);
    // times 100: the depth a shader reads from the position's w is in centimeters
    float4 at = mul(projection, float4(mul(skin, float4(v.p, 1)).xyz, 1)) * 100;
    float3 n = normalize(mul(turn, v.n));
    float3 t = mul(turn, v.tangent.xyz);
    // no direction of the uv here: any one that is square to the normal
    if (dot(v.tangent.xyz, v.tangent.xyz) < 1e-8) t = cross(n, abs(n.z) < .9 ? float3(0, 0, 1) : float3(1, 0, 0));
    t = normalize(t - n * dot(n, t));
    float hand = v.tangent.w < 0 ? -1 : 1;
    if (determinant((float3x3)skin) < 0) hand = -hand;
    float4 uv = float4(v.uv, dot(gradient.xyz, v.p) + gradient.w, 0);
    Out o;
)HLSL";

// The inputs a vertex shader has to fill, in the order of their place. Two small ones may share a register.
std::vector<D3D11_SIGNATURE_PARAMETER_DESC> signature(ID3D11ShaderReflection* shader, unsigned inputs)
{
    std::vector<D3D11_SIGNATURE_PARAMETER_DESC> all;
    for (unsigned i = 0; i < inputs; ++i) {
        D3D11_SIGNATURE_PARAMETER_DESC in{};
        require(shader->GetInputParameterDesc(i, &in), "Read a shader input");
        if (in.SystemValueType == D3D_NAME_UNDEFINED || in.SystemValueType == D3D_NAME_POSITION) all.push_back(in);
        else if (in.SystemValueType != D3D_NAME_IS_FRONT_FACE && in.SystemValueType != D3D_NAME_SAMPLE_INDEX &&
                 in.SystemValueType != D3D_NAME_PRIMITIVE_ID)
            throw std::runtime_error("Unsupported shader system input");
    }
    std::ranges::sort(all, {}, [](const auto& in) { return in.Register * 4 + std::countr_zero(unsigned{in.Mask}); });
    return all;
}

// Output fields that end up in exactly the register and components a pixel shader reads; holes are filled up.
struct Registers {
    std::string fields, values;
    unsigned place = 0, holes = 0; // place: the next free component, counted from the start

    void hole(unsigned count)
    {
        const auto n = "hole" + std::to_string(holes++);
        fields += "    float" + std::to_string(count) + " " + n + " : UNUSED" + std::to_string(holes) + ";\n";
        values += "    o." + n + " = 0;\n";
        place += count;
    }
    void fill()
    {
        if (place % 4) hole(4 - place % 4);
    }
    void add(const D3D11_SIGNATURE_PARAMETER_DESC& in, const std::string& value)
    {
        const unsigned first = std::countr_zero(unsigned{in.Mask}), at = in.Register * 4 + first;
        if (at < place || in.Register >= 32 || (unsigned{in.Mask} >> first) != ((1u << std::popcount(unsigned{in.Mask})) - 1u)) throw std::runtime_error("two inputs on one place in register " + std::to_string(in.Register));
        while (place < at) hole(std::min(4 - place % 4, at - place));
        const auto count = static_cast<unsigned>(std::popcount(unsigned{in.Mask})), n = place;
        const bool position = in.SystemValueType == D3D_NAME_POSITION;
        fields += "    float" + std::to_string(count) + " v" + std::to_string(n) + " : " +
            (position ? std::string{"SV_Position"} : in.SemanticName + std::to_string(in.SemanticIndex)) + ";\n";
        values += "    o.v" + std::to_string(n) + " = ((float4)(" + value + "))." + std::string{"xyzw"}.substr(0, count) + ";\n";
        place += count;
    }
};

// A vertex shader whose outputs lie register for register where the pixel shader reads them.
std::string vertex_source(ID3D11ShaderReflection* shader, unsigned inputs)
{
    const auto inputs_of = signature(shader, inputs);
    Registers out;
    for (const auto& in : inputs_of) {
        const std::string semantic = in.SemanticName;
        const bool position = in.SystemValueType == D3D_NAME_POSITION;
        const char* value = nullptr;
        if (position) value = "at";
        else if (semantic == "COLOR" && in.SemanticIndex == 0) value = "1";
        else if (semantic == "TEXCOORD") {
            if (in.SemanticIndex == 0) value = "uv";
            else if (in.SemanticIndex == 7) value = "float4(0, 0, 0, 1)"; // no fog on the gun
            else if (in.SemanticIndex == 10) value = "float4(t, 0)";
            else if (in.SemanticIndex == 11) value = "float4(n, hand)";
        }
        if (in.ComponentType != D3D_REGISTER_COMPONENT_FLOAT32 || in.Mask == 0 ||
            !value)
            throw std::runtime_error("Unsupported shader vertex input");
        out.add(in, value ? value : "0");
    }
    out.fill();
    if (std::ranges::none_of(inputs_of, [](const auto& in){return in.SystemValueType==D3D_NAME_POSITION;})) {
        out.fields += "    float4 position : SV_Position;\n";
        out.values += "    o.position = at;\n";
    }
    return vertex_head + ("struct Out {\n" + out.fields) + "};\n" + vertex_body + out.values + "    return o;\n}\n";
}

ComPtr<ID3D11ShaderResourceView> cube_picture(ID3D11Device* device, std::span<const std::byte> file)
{
    std::array<std::uint32_t, 3> head{};
    if (file.size() < 20 || std::memcmp(file.data(), "AVCUBE01", 8) != 0) throw std::runtime_error("bad cube picture");
    std::memcpy(head.data(), file.data() + 8, sizeof head);
    const auto [format, size, mips] = head;
    const bool blocks = format == DXGI_FORMAT_BC6H_UF16 || format == DXGI_FORMAT_BC6H_SF16 || format == DXGI_FORMAT_BC7_UNORM;
    const std::size_t each = blocks ? 16 : format == DXGI_FORMAT_R16G16B16A16_FLOAT ? 8 : format == DXGI_FORMAT_B8G8R8A8_UNORM ? 4 : 0;
    if (!each || !size || size > 4096 || !mips || mips > std::bit_width(size) || file.size() > 256u*1024u*1024u) throw std::runtime_error("cube picture of an unknown kind");
    std::vector<D3D11_SUBRESOURCE_DATA> data(std::size_t{6} * mips);
    std::size_t at = 20;
    for (std::uint32_t mip = 0; mip < mips; ++mip) {
        const std::size_t side = std::max(1u, size >> mip), across = blocks ? (side + 3) / 4 : side, bytes = across * across * each;
        for (std::size_t face = 0; face < 6; ++face, at += bytes) {
            if (at + bytes > file.size()) throw std::runtime_error("cube picture cut short");
            data[face * mips + mip] = {file.data() + at, static_cast<UINT>(across * each), 0};
        }
    }
    if (at != file.size()) throw std::runtime_error("Unexpected cube payload size");
    const D3D11_TEXTURE2D_DESC desc{size, size, mips, 6, static_cast<DXGI_FORMAT>(format), {1, 0}, D3D11_USAGE_IMMUTABLE,
                                    D3D11_BIND_SHADER_RESOURCE, 0, D3D11_RESOURCE_MISC_TEXTURECUBE};
    ComPtr<ID3D11Texture2D> texture;
    ComPtr<ID3D11ShaderResourceView> view;
    require(device->CreateTexture2D(&desc, data.data(), &texture), "Create a cube picture");
    require(device->CreateShaderResourceView(texture.Get(), nullptr, &view), "Create a cube picture");
    return view;
}

// A flat picture with light above 1: "AVFLOAT1", width and height, then half floats.
ComPtr<ID3D11ShaderResourceView> float_picture(ID3D11Device* device, std::span<const std::byte> file)
{
    std::array<std::uint32_t, 2> size{};
    if (file.size() < 16 || std::memcmp(file.data(), "AVFLOAT1", 8) != 0) throw std::runtime_error("bad float picture");
    std::memcpy(size.data(), file.data() + 8, sizeof size);
    const auto [w, h] = size;
    if (!w || !h || w > 4096 || h > 4096 || file.size() != 16 + std::size_t{w} * h * 8) throw std::runtime_error("bad float picture");
    const D3D11_TEXTURE2D_DESC desc{w, h, 1, 1, DXGI_FORMAT_R16G16B16A16_FLOAT, {1, 0}, D3D11_USAGE_IMMUTABLE, D3D11_BIND_SHADER_RESOURCE, 0, 0};
    const D3D11_SUBRESOURCE_DATA data{file.data() + 16, w * 8, 0};
    ComPtr<ID3D11Texture2D> texture;
    ComPtr<ID3D11ShaderResourceView> view;
    require(device->CreateTexture2D(&desc, &data, &texture), "Create a float picture");
    require(device->CreateShaderResourceView(texture.Get(), nullptr, &view), "Create a float picture");
    return view;
}


ComPtr<ID3DBlob> compile(std::string_view source, const char* entry, const char* target, const D3D_SHADER_MACRO* macros=nullptr)
{
    ComPtr<ID3DBlob> code, error;
    if (FAILED(D3DCompile(source.data(), source.size(), "local game shader", macros, nullptr, entry,
                          target, D3DCOMPILE_ENABLE_STRICTNESS, 0, &code, &error)))
        throw std::runtime_error(error ? static_cast<const char*>(error->GetBufferPointer()) : "Shader compilation failed");
    return code;
}
ComPtr<ID3D11Buffer> buffer(ID3D11Device* device, unsigned size)
{
    D3D11_BUFFER_DESC desc{};
    desc.ByteWidth = size;
    desc.BindFlags = D3D11_BIND_CONSTANT_BUFFER;
    ComPtr<ID3D11Buffer> result;
    require(device->CreateBuffer(&desc,nullptr,&result),"Create game shader constants");
    return result;
}
bool name_ok(std::string_view s)
{
    return !s.empty() && s.size() <= 240 && s.front() != '/' && s.find("..") == s.npos &&
        s.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-. /") == s.npos;
}
std::string member_name(const json& item, const char* key)
{
    const auto name = item.at(key).get<std::string>();
    if (!name_ok(name)) throw std::runtime_error("Invalid local shader asset name");
    return name;
}
void finite_values(std::span<const float> values)
{
    if (std::ranges::any_of(values, [](float v){return !std::isfinite(v);}))
        throw std::runtime_error("Non-finite shader parameters");
}
void bytes_ok(std::span<const std::byte> code)
{
    if (code.size() < 32 || code.size() > 4u*1024u*1024u || std::memcmp(code.data(),"DXBC",4))
        throw std::runtime_error("Invalid DXBC shader");
    std::uint32_t length{};
    std::memcpy(&length,code.data()+24,sizeof length);
    if (length != code.size()) throw std::runtime_error("Truncated DXBC shader");
}

enum class Live { time,view_size,ambient,sun,sun_light,place,place_tint,to_world,world_to_clip,forward,pre_exposure,ortho,view_axes,view_to_world };
struct LiveName { const char* name; Live value; unsigned width; };
constexpr LiveName live_names[] {
    {"time",Live::time,1},{"viewSize",Live::view_size,4},{"ambient",Live::ambient,3},
    {"sun",Live::sun,3},{"sunLight",Live::sun_light,3},{"place",Live::place,1},
    {"placeTint",Live::place_tint,2},{"toWorld",Live::to_world,16},{"worldToClip",Live::world_to_clip,16},
    {"forward",Live::forward,3},{"preExposure",Live::pre_exposure,1},{"ortho",Live::ortho,1},
    {"viewAxes",Live::view_axes,12},{"viewToWorld",Live::view_to_world,12}
};
constexpr std::array<std::string_view,17> events{"equip","reload","inspect","fire","magazine","idle","kill","kills","meter",
    "attack1","attack2","attack3","attack4","attack5","heavy","zoomIn","zoomOut"};
} // namespace

struct Material::Impl {
    struct Block { unsigned slot{}; std::vector<float> base, numbers; ComPtr<ID3D11Buffer> gpu; };
    struct LiveItem { unsigned block{}, at{}; Live value{}; };
    struct Move { unsigned block{}, event{}; std::vector<unsigned> at; std::vector<float> times, rows;
        std::array<float,2> loop{}, counts{}; };
    struct Texture { unsigned slot{}, sampler{}; ComPtr<ID3D11ShaderResourceView> view; ComPtr<ID3D11SamplerState> filter; };
    std::vector<Block> blocks;
    std::vector<LiveItem> live;
    std::vector<Move> moves;
    std::vector<Texture> textures;
    ComPtr<ID3D11PixelShader> ps;
    ComPtr<ID3D11VertexShader> vs;
    ComPtr<ID3D11InputLayout> layout;
    ComPtr<ID3D11Buffer> frame, bones;
    ComPtr<ID3D11BlendState> blend;
    std::array<ComPtr<ID3D11RasterizerState>,2> raster;
    glm::vec4 gradient{};
    bool transparent{};
};

Material::Material(std::unique_ptr<Impl> impl):impl_(std::move(impl)) {}
Material::~Material()=default;
bool Material::transparent() const { return impl_->transparent; }

std::shared_ptr<Material> Material::load(ID3D11Device* device,const json& spec,const Bytes& bytes,
                                         const Picture& picture,VertexPlaces places)
{
    if (!device || !spec.is_object() || spec.contains("vs"))
        throw std::runtime_error("Only the reflected viewmodel vertex layout is supported");
    const auto code = bytes(member_name(spec,"ps"));
    bytes_ok(code);
    ComPtr<ID3D11ShaderReflection> reflection;
    require(D3DReflect(code.data(),code.size(),IID_PPV_ARGS(&reflection)),"Reflect game shader");
    D3D11_SHADER_DESC desc{};
    require(reflection->GetDesc(&desc),"Describe game shader");
    if (D3D11_SHVER_GET_TYPE(desc.Version)!=D3D11_SHVER_PIXEL_SHADER ||
        D3D11_SHVER_GET_MAJOR(desc.Version)>5 || desc.InputParameters>32 || desc.OutputParameters!=1 ||
        desc.BoundResources>128)
        throw std::runtime_error("Unsupported shader stage or resource count");
    D3D11_SIGNATURE_PARAMETER_DESC output{};
    require(reflection->GetOutputParameterDesc(0,&output),"Reflect shader output");
    if (output.SystemValueType!=D3D_NAME_TARGET || output.SemanticIndex!=0)
        throw std::runtime_error("Shader must output one colour");
    std::map<unsigned,unsigned> required_blocks, required_textures;
    std::map<unsigned,bool> required_samplers;
    for (unsigned i=0;i<desc.BoundResources;++i) {
        D3D11_SHADER_INPUT_BIND_DESC res{};
        require(reflection->GetResourceBindingDesc(i,&res),"Reflect shader resource");
        if (res.BindCount!=1) throw std::runtime_error("Shader resource arrays not supported");
        if (res.Type==D3D_SIT_CBUFFER) {
            D3D11_SHADER_BUFFER_DESC cb{};
            require(reflection->GetConstantBufferByName(res.Name)->GetDesc(&cb),"Reflect shader buffer");
            if (!cb.Size || cb.Size>65536 || cb.Size%16 || res.BindPoint>=14)
                throw std::runtime_error("Invalid shader constant buffer");
            required_blocks.emplace(res.BindPoint,cb.Size/4);
        } else if (res.Type==D3D_SIT_TEXTURE &&
                   (res.Dimension==D3D_SRV_DIMENSION_TEXTURE2D || res.Dimension==D3D_SRV_DIMENSION_TEXTURECUBE)) {
            required_textures.emplace(res.BindPoint,static_cast<unsigned>(res.Dimension));
        } else if (res.Type==D3D_SIT_SAMPLER) required_samplers.emplace(res.BindPoint,false);
        else throw std::runtime_error("Unsupported shader resource type");
    }
    const auto objects=[&](const char* key, std::size_t limit) {
        const auto value=spec.value(key,json::array());
        if (!value.is_array() || value.size()>limit) throw std::runtime_error("Invalid shader descriptor array");
        return value;
    };
    auto out=std::make_unique<Impl>();
    for (const auto& item:objects("buffers",14)) {
        const unsigned slot=item.at("slot").get<unsigned>();
        const auto req=required_blocks.find(slot);
        if (item.value("vertex",false) || req==required_blocks.end())
            throw std::runtime_error("Unexpected or duplicate shader constant buffer");
        auto numbers=item.at("floats").get<std::vector<float>>();
        finite_values(numbers);
        if (numbers.size()>req->second) throw std::runtime_error("Shader buffer too large");
        numbers.resize(req->second,0.f);
        out->blocks.push_back({slot,numbers,numbers,buffer(device,req->second*4)});
        required_blocks.erase(req);
    }
    if (!required_blocks.empty()) throw std::runtime_error("Missing shader constant buffer");
    const auto block_index=[&](const json& item) {
        if (item.value("vertex",false)) throw std::runtime_error("Vertex constant data is unsupported");
        const auto slot=item.at("slot").get<unsigned>();
        const auto it=std::ranges::find(out->blocks,slot,&Impl::Block::slot);
        if (it==out->blocks.end()) throw std::runtime_error("Missing animation buffer");
        return static_cast<unsigned>(it-out->blocks.begin());
    };
    for (const auto& item:objects("live",128)) {
        const unsigned block=block_index(item);
        const auto name=item.at("value").get<std::string>();
        const auto it=std::ranges::find_if(live_names,[&](auto n){return name==n.name;});
        const auto reg=item.at("register").get<unsigned>(), comp=item.value("comp",0u);
        if (it==std::end(live_names) || reg>4095 || comp>3 || reg*4u+comp+it->width>out->blocks[block].base.size())
            throw std::runtime_error("Invalid live shader constant");
        out->live.push_back({block,reg*4+comp,it->value});
    }
    for (const auto& item:objects("moves",128)) {
        Impl::Move move{};
        move.block=block_index(item);
        const auto event=item.at("on").get<std::string>();
        const auto it=std::ranges::find(events,event);
        if (it==events.end() || item.value("turn",-1.f)>=0.f)
            throw std::runtime_error("Unsupported shader animation transition");
        move.event=static_cast<unsigned>(it-events.begin());
        move.at=item.at("at").get<std::vector<unsigned>>();
        move.times=item.at("times").get<std::vector<float>>();
        move.rows=item.at("rows").get<std::vector<float>>();
        move.loop=item.value("loop",move.loop);
        move.counts=item.value("kills",move.counts);
        finite_values(move.times); finite_values(move.rows); finite_values(move.loop); finite_values(move.counts);
        if (move.at.empty() || move.at.size()>128 || move.times.empty() || move.times.size()>4096 ||
            move.rows.size()!=move.at.size()*move.times.size() || move.times.front()<0.f ||
            std::adjacent_find(move.times.begin(),move.times.end(),std::greater_equal{})!=move.times.end() ||
            move.counts[0]<0 || move.counts[1]<move.counts[0] || move.loop[0]<0 || move.loop[1]<move.loop[0] || move.loop[1]>move.times.back() ||
            std::ranges::any_of(move.at,[&](unsigned at){return at>=out->blocks[move.block].base.size();}))
            throw std::runtime_error("Invalid shader animation curve");
        out->moves.push_back(std::move(move));
    }
    std::map<unsigned,std::pair<std::string,bool>> sampler_rules;
    for (const auto& item:objects("textures",128)) {
        Impl::Texture tex{};
        tex.slot=item.at("slot").get<unsigned>();
        tex.sampler=item.value("sampler",tex.slot);
        const auto req=required_textures.find(tex.slot);
        if (item.value("vertex",false) || req==required_textures.end() || tex.sampler>=16 ||
            !item.value("engine",std::string{}).empty())
            throw std::runtime_error("Missing or unsupported shader texture");
        const auto name=member_name(item,"picture");
        if (item.value("cube",false)) tex.view=cube_picture(device,bytes(name));
        else if (name.ends_with(".float")) tex.view=float_picture(device,bytes(name));
        else tex.view=picture(name,item.value("srgb",false));
        D3D11_SHADER_RESOURCE_VIEW_DESC view{};
        if (!tex.view) throw std::runtime_error("Shader texture not installed");
        tex.view->GetDesc(&view);
        if (static_cast<unsigned>(view.ViewDimension)!=req->second) throw std::runtime_error("Shader texture layout mismatch");
        // A palette can share its point sampler with other maps. Restrict just its
        // view so generated mip levels cannot blend adjacent chroma rows.
        if (view.ViewDimension == D3D11_SRV_DIMENSION_TEXTURE2D && view.Texture2D.MipLevels > 1 &&
            item.value("nearest", false) && !item.value("mips", false)) {
            ComPtr<ID3D11Resource> resource;
            tex.view->GetResource(&resource);
            ComPtr<ID3D11Texture2D> texture;
            require(resource.As(&texture), "Read palette dimensions");
            D3D11_TEXTURE2D_DESC desc{};
            texture->GetDesc(&desc);
            if (std::min(desc.Width, desc.Height) < 32) {
                view.Texture2D.MipLevels = 1;
                require(device->CreateShaderResourceView(texture.Get(), &view, tex.view.ReleaseAndGetAddressOf()),
                        "Create palette base view");
            }
        }
        required_textures.erase(req);
        const auto edges=item.value("edges",item.value("clamp",false)?std::string("cc"):std::string("ww"));
        if (edges.size()!=2) throw std::runtime_error("Unknown texture edge mode");
        const auto rule=std::pair{edges,item.value("nearest",false)};
        if (const auto [it,inserted]=sampler_rules.emplace(tex.sampler,rule); !inserted && it->second!=rule)
            throw std::runtime_error("Conflicting shared sampler");
        const auto mode=[](char c) {
            if(c=='c')return D3D11_TEXTURE_ADDRESS_CLAMP;
            if(c=='w')return D3D11_TEXTURE_ADDRESS_WRAP;
            if(c=='m')return D3D11_TEXTURE_ADDRESS_MIRROR;
            throw std::runtime_error("Unknown texture edge mode");
        };
        D3D11_SAMPLER_DESC sampler{};
        sampler.Filter=item.value("nearest",false)?D3D11_FILTER_MIN_MAG_MIP_POINT:D3D11_FILTER_ANISOTROPIC;
        sampler.AddressU=mode(edges[0]); sampler.AddressV=sampler.AddressW=mode(edges[1]);
        sampler.MaxAnisotropy=8; sampler.MaxLOD=D3D11_FLOAT32_MAX; sampler.ComparisonFunc=D3D11_COMPARISON_NEVER;
        require(device->CreateSamplerState(&sampler,&tex.filter),"Create game sampler");
        if (const auto found=required_samplers.find(tex.sampler);found!=required_samplers.end()) found->second=true;
        out->textures.push_back(std::move(tex));
    }
    if (!required_textures.empty() || std::ranges::any_of(required_samplers,[](const auto& entry){return !entry.second;}))
        throw std::runtime_error("Missing shader texture or sampler");
    const auto kind=spec.value("blend",std::string("opaque"));
    if (kind!="opaque" && kind!="masked" && kind!="translucent" && kind!="additive" && kind!="composite")
        throw std::runtime_error("Unsupported shader blend");
    out->transparent=kind!="opaque" && kind!="masked";
    const bool covers=kind=="translucent" || kind=="composite";
    D3D11_BLEND_DESC blend{};
    auto& rt=blend.RenderTarget[0];
    rt.BlendEnable=TRUE; rt.BlendOp=rt.BlendOpAlpha=D3D11_BLEND_OP_ADD;
    rt.SrcBlend=kind=="translucent"?D3D11_BLEND_SRC_ALPHA:D3D11_BLEND_ONE;
    rt.DestBlend=covers?D3D11_BLEND_INV_SRC_ALPHA:out->transparent?D3D11_BLEND_ONE:D3D11_BLEND_ZERO;
    rt.SrcBlendAlpha=D3D11_BLEND_ZERO;
    rt.DestBlendAlpha=covers?D3D11_BLEND_INV_SRC_ALPHA:out->transparent?D3D11_BLEND_ONE:D3D11_BLEND_ZERO;
    rt.RenderTargetWriteMask=D3D11_COLOR_WRITE_ENABLE_ALL;
    require(device->CreateBlendState(&blend,&out->blend),"Create game material blend");
    D3D11_RASTERIZER_DESC raster{};
    raster.FillMode=D3D11_FILL_SOLID;
    raster.CullMode=spec.value("twoSided",false)?D3D11_CULL_NONE:D3D11_CULL_BACK;
    raster.DepthClipEnable=raster.MultisampleEnable=TRUE;
    for (int mirror=0;mirror<2;++mirror) {
        raster.FrontCounterClockwise=!mirror;
        require(device->CreateRasterizerState(&raster,&out->raster[mirror]),"Create game material rasterizer");
    }
    const auto g=spec.value("gradient",std::array<float,4>{});
    finite_values(g);
    out->gradient={g[0],g[1],g[2],g[3]};
    const auto vertex=compile(vertex_source(reflection.Get(),desc.InputParameters),"main","vs_5_0");
    require(device->CreateVertexShader(vertex->GetBufferPointer(),vertex->GetBufferSize(),nullptr,&out->vs),"Create matching vertex shader");
    require(device->CreatePixelShader(code.data(),code.size(),nullptr,&out->ps),"Create game pixel shader");
    const D3D11_INPUT_ELEMENT_DESC elements[]{
        {"POSITION",0,DXGI_FORMAT_R32G32B32_FLOAT,0,places.position},
        {"NORMAL",0,DXGI_FORMAT_R32G32B32_FLOAT,0,places.normal},
        {"TEXCOORD",0,DXGI_FORMAT_R32G32_FLOAT,0,places.uv},
        {"BLENDINDICES",0,DXGI_FORMAT_R8G8B8A8_UINT,0,places.joints},
        {"BLENDWEIGHT",0,DXGI_FORMAT_R8G8B8A8_UNORM,0,places.weights},
        {"TANGENT",0,DXGI_FORMAT_R32G32B32A32_FLOAT,0,places.tangent}};
    require(device->CreateInputLayout(elements,static_cast<UINT>(std::size(elements)),vertex->GetBufferPointer(),
              vertex->GetBufferSize(),&out->layout),"Create game material vertex layout");
    out->frame=buffer(device,sizeof(FrameConstants)); out->bones=buffer(device,256*sizeof(glm::mat4));
    return std::shared_ptr<Material>(new Material(std::move(out)));
}

void Material::bind(ID3D11DeviceContext* ctx,const Frame& frame)
{
    auto& m=*impl_;
    const auto world=to_game(frame.view_to_world);
    const FrameConstants constants{frame.projection,world,m.gradient};
    ctx->UpdateSubresource(m.frame.Get(),0,nullptr,&constants,0,0);
    std::array<glm::mat4,256> bones;
    bones.fill(glm::mat4{1});
    std::copy_n(frame.bones.begin(),std::min(bones.size(),frame.bones.size()),bones.begin());
    ctx->UpdateSubresource(m.bones.Get(),0,nullptr,bones.data(),0,0);
    for (auto& block:m.blocks) block.numbers=block.base;
    for (const auto& item:m.live) {
        float* out=m.blocks[item.block].numbers.data()+item.at;
        const auto put=[&](const auto& v){std::memcpy(out,glm::value_ptr(v),sizeof(v));};
        switch(item.value) {
        case Live::time: *out=frame.seconds; break;
        case Live::view_size: put(glm::vec4{frame.size,1.f/glm::max(frame.size.x,1.f),1.f/glm::max(frame.size.y,1.f)});break;
        case Live::ambient: put(frame.ambient);break;
        case Live::sun: {const auto sun=glm::mat3(world)*frame.sun; put(glm::dot(sun,sun)>1e-12f?glm::normalize(sun):glm::vec3{0,0,1});break;}
        case Live::sun_light: put(frame.sun_light);break;
        case Live::place: *out=frame.place;break;
        case Live::place_tint: put(frame.place / std::max(frame.ambient.x,1e-3f) * glm::vec2(frame.ambient.y,frame.ambient.z));break;
        case Live::to_world:put(world);break;
        case Live::view_axes:
        case Live::view_to_world: {
            // Directions use unit vectors, positions use centimeters.
            glm::mat3 basis = glm::mat3(world) / 100.f;
            basis[2] = -basis[2];
            if (item.value == Live::view_axes) basis = glm::transpose(basis);
            put(glm::mat3x4{glm::vec4{basis[0],0}, glm::vec4{basis[1],0}, glm::vec4{basis[2],0}});
            break;
        }
        case Live::world_to_clip:put(frame.projection*100.f*glm::inverse(world));break;
        case Live::forward:put(glm::normalize(-glm::vec3(world[2])));break;
        case Live::pre_exposure:*out=1;break;
        case Live::ortho:*out=frame.projection[3][3]>.5f?1.f:0.f;break;
        }
    }
    // Evaluate the snapshot each draw. Rewinding a replay never keeps a future material value.
    for(const auto& move:m.moves) {
        const float now=frame.clocks[move.event];
        if (!std::isfinite(now) || now<0 || (move.counts[1]>0 && (frame.clocks[7]<move.counts[0] || frame.clocks[7]>=move.counts[1]))) continue;
        const bool loops=move.loop[1]>move.loop[0];
        const float age=loops&&now>=move.loop[1]?move.loop[0]+std::fmod(now-move.loop[0],move.loop[1]-move.loop[0]):std::min(now,move.times.back());
        const auto next=static_cast<std::size_t>(std::ranges::upper_bound(move.times,age)-move.times.begin());
        const auto a=next?next-1:0,b=std::min(next,move.times.size()-1);
        const float t=b>a?std::clamp((age-move.times[a])/(move.times[b]-move.times[a]),0.f,1.f):0.f;
        for(std::size_t i=0;i<move.at.size();++i)
            m.blocks[move.block].numbers[move.at[i]]=std::lerp(move.rows[a*move.at.size()+i],move.rows[b*move.at.size()+i],t);
    }
    ctx->IASetInputLayout(m.layout.Get());
    ctx->VSSetShader(m.vs.Get(),nullptr,0);ctx->PSSetShader(m.ps.Get(),nullptr,0);
    ctx->VSSetConstantBuffers(0,1,m.frame.GetAddressOf());ctx->VSSetConstantBuffers(10,1,m.bones.GetAddressOf());
    for(const auto& block:m.blocks) {
        ctx->UpdateSubresource(block.gpu.Get(),0,nullptr,block.numbers.data(),0,0);
        ctx->PSSetConstantBuffers(block.slot,1,block.gpu.GetAddressOf());
    }
    for(const auto& tex:m.textures) {
        ctx->PSSetShaderResources(tex.slot,1,tex.view.GetAddressOf());
        ctx->PSSetSamplers(tex.sampler,1,tex.filter.GetAddressOf());
    }
    ctx->RSSetState(m.raster[frame.mirrored?1:0].Get());
    ctx->OMSetBlendState(m.blend.Get(),nullptr,UINT_MAX);
}

struct Layer::Impl {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11VertexShader> vs;
    std::array<ComPtr<ID3D11PixelShader>,2> ps;
    ComPtr<ID3D11Texture2D> texture;
    ComPtr<ID3D11RenderTargetView> target;
    ComPtr<ID3D11ShaderResourceView> view;
    ComPtr<ID3D11BlendState> blend;
    ComPtr<ID3D11RasterizerState> raster;
    ComPtr<ID3D11DepthStencilState> depth_off;
    D3D11_TEXTURE2D_DESC desc{};
};

Layer::Layer(ID3D11Device* device):impl_(std::make_unique<Impl>())
{
    auto& l=*impl_; l.device=device;
    static constexpr char shader[] =
#include "../film_shader.inc"
#include "gun_film.inc"
    R"HLSL(
#if MSAA
Texture2DMS<float4> light : register(t0);
#else
Texture2D<float4> light : register(t0);
#endif
float4 screen(uint id : SV_VertexID) : SV_Position {
    return float4(id == 1 ? 3 : -1, id == 2 ? -3 : 1, 0, 1);
}
float3 encode(float3 c) {
    c=saturate(c);
    return c<=.0031308 ? c*12.92 : 1.055*pow(max(c,1e-6),1/2.4)-.055;
}
#if MSAA
float4 show(float4 at:SV_Position,uint sample:SV_SampleIndex):SV_Target {
    float4 v=light.Load(int2(at.xy),sample);
#else
float4 show(float4 at:SV_Position):SV_Target {
    float4 v=light.Load(int3(at.xy,0));
#endif
    float3 c=min(max(v.rgb,0),1000);
    return float4(encode(gun_film(c,c)),saturate(v.a));
}
)HLSL";
    const auto vs=compile(shader,"screen","vs_5_0");
    require(device->CreateVertexShader(vs->GetBufferPointer(),vs->GetBufferSize(),nullptr,&l.vs),"Create material composite vertex");
    for (unsigned i=0;i<2;++i) {
        const D3D_SHADER_MACRO macros[]{{"MSAA",i?"1":"0"},{nullptr,nullptr}};
        const auto ps=compile(shader,"show","ps_5_0",macros);
        require(device->CreatePixelShader(ps->GetBufferPointer(),ps->GetBufferSize(),nullptr,&l.ps[i]),"Create material composite pixel");
    }
    D3D11_BLEND_DESC blend{};
    auto& rt=blend.RenderTarget[0];
    rt.BlendEnable=TRUE;rt.SrcBlend=D3D11_BLEND_ONE;rt.DestBlend=D3D11_BLEND_SRC_ALPHA;rt.BlendOp=D3D11_BLEND_OP_ADD;
    rt.SrcBlendAlpha=D3D11_BLEND_ZERO;rt.DestBlendAlpha=D3D11_BLEND_ONE;rt.BlendOpAlpha=D3D11_BLEND_OP_ADD;
    rt.RenderTargetWriteMask=D3D11_COLOR_WRITE_ENABLE_ALL;
    require(device->CreateBlendState(&blend,&l.blend),"Create layer blend");
    D3D11_RASTERIZER_DESC raster{};
    raster.FillMode=D3D11_FILL_SOLID;raster.CullMode=D3D11_CULL_NONE;
    raster.MultisampleEnable=raster.DepthClipEnable=TRUE;
    require(device->CreateRasterizerState(&raster,&l.raster),"Create layer rasterizer");
    D3D11_DEPTH_STENCIL_DESC depth{};
    depth.DepthFunc=D3D11_COMPARISON_ALWAYS;depth.DepthWriteMask=D3D11_DEPTH_WRITE_MASK_ZERO;
    require(device->CreateDepthStencilState(&depth,&l.depth_off),"Create layer depth state");
}
Layer::~Layer()=default;
void Layer::prepare(ID3D11DepthStencilView* depth)
{
    if(!depth)throw std::runtime_error("Shader layer needs a depth buffer");
    auto& l=*impl_;
    ComPtr<ID3D11Resource> resource;ComPtr<ID3D11Texture2D> texture;
    depth->GetResource(&resource);require(resource.As(&texture),"Read material depth buffer");
    D3D11_TEXTURE2D_DESC desc{};texture->GetDesc(&desc);
    const auto& old=l.desc;
    if(l.target && old.Width==desc.Width && old.Height==desc.Height &&
        old.SampleDesc.Count==desc.SampleDesc.Count && old.SampleDesc.Quality==desc.SampleDesc.Quality)return;
    desc.Format=DXGI_FORMAT_R16G16B16A16_FLOAT;desc.Usage=D3D11_USAGE_DEFAULT;
    desc.ArraySize=desc.MipLevels=1;desc.CPUAccessFlags=desc.MiscFlags=0;
    desc.BindFlags=D3D11_BIND_RENDER_TARGET|D3D11_BIND_SHADER_RESOURCE;
    ComPtr<ID3D11RenderTargetView> target;ComPtr<ID3D11ShaderResourceView> view;
    require(l.device->CreateTexture2D(&desc,nullptr,texture.ReleaseAndGetAddressOf()),"Allocate material layer");
    require(l.device->CreateRenderTargetView(texture.Get(),nullptr,&target),"Create material layer target");
    require(l.device->CreateShaderResourceView(texture.Get(),nullptr,&view),"Create material layer texture");
    l.texture=std::move(texture);l.target=std::move(target);l.view=std::move(view);l.desc=desc;
}
void Layer::open(ID3D11DeviceContext* ctx,ID3D11DepthStencilView* depth)
{
    auto& l=*impl_;
    static constexpr float empty[]{0,0,0,1};
    ctx->ClearRenderTargetView(l.target.Get(),empty);
    ctx->OMSetRenderTargets(1,l.target.GetAddressOf(),depth);
}
void Layer::composite(ID3D11DeviceContext* ctx,ID3D11RenderTargetView* target)
{
    auto& l=*impl_;
    // Remove any pack SRVs before reading the completed layer, and do not leave them bound to later draws.
    std::array<ID3D11ShaderResourceView*,D3D11_COMMONSHADER_INPUT_RESOURCE_SLOT_COUNT> clear{};
    ctx->PSSetShaderResources(0,static_cast<UINT>(clear.size()),clear.data());
    ctx->OMSetRenderTargets(1,&target,nullptr);
    ctx->OMSetDepthStencilState(l.depth_off.Get(),0);
    ctx->OMSetBlendState(l.blend.Get(),nullptr,UINT_MAX);
    ctx->RSSetState(l.raster.Get());
    ctx->IASetInputLayout(nullptr);
    ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
    ctx->VSSetShader(l.vs.Get(),nullptr,0);
    ctx->PSSetShader(l.ps[l.desc.SampleDesc.Count>1?1:0].Get(),nullptr,0);
    ctx->PSSetShaderResources(0,1,l.view.GetAddressOf());
    ctx->Draw(3,0);
    ID3D11ShaderResourceView* null=nullptr;
    ctx->PSSetShaderResources(0,1,&null);
}

} // namespace av::render::game_shader
