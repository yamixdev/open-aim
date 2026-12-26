#include "../../engine/render/viewmodel/game_shader.hpp"
#include "../../engine/render/viewmodel/stock_shader_cache.hpp"

#include <doctest/doctest.h>
#include <d3dcompiler.h>
#include <wrl/client.h>
#include <array>
#include <cstddef>
#include <cstdint>

namespace {
using av::render::game_shader::Material;
using av::render::game_shader::Frame;
using av::render::game_shader::Layer;
using Microsoft::WRL::ComPtr;
using nlohmann::json;
struct Vertex {
    glm::vec3 p,n;
    glm::vec2 uv;
    std::array<std::uint8_t,4> joints{0,0,0,0},weights{255,0,0,0};
    glm::vec4 tangent{1,0,0,1};
};
constexpr av::render::game_shader::VertexPlaces places{
    offsetof(Vertex,p),offsetof(Vertex,n),offsetof(Vertex,uv),offsetof(Vertex,tangent),offsetof(Vertex,joints),offsetof(Vertex,weights)
};
struct Scene {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<ID3D11Texture2D> color, staging, depth;
    ComPtr<ID3D11RenderTargetView> target;
    ComPtr<ID3D11DepthStencilView> dsv;
    ComPtr<ID3D11Buffer> vertices;
    ComPtr<ID3DBlob> code;
    static constexpr unsigned width=16, height=16;
    Scene()
    {
        REQUIRE(SUCCEEDED(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_WARP,nullptr,0,nullptr,0,
                                            D3D11_SDK_VERSION,&device,nullptr,&ctx)));
        static constexpr char shader[]="cbuffer Tint:register(b2){float4 tint;}; float4 main():SV_Target{return tint;}";
        ComPtr<ID3DBlob> error;
        REQUIRE(SUCCEEDED(D3DCompile(shader,sizeof(shader)-1,"fixture",nullptr,nullptr,"main","ps_5_0",0,0,&code,&error)));
        D3D11_TEXTURE2D_DESC t{};
        t.Width=width;t.Height=height;t.ArraySize=t.MipLevels=1;t.SampleDesc.Count=1;
        t.Format=DXGI_FORMAT_R8G8B8A8_UNORM;t.BindFlags=D3D11_BIND_RENDER_TARGET;
        REQUIRE(SUCCEEDED(device->CreateTexture2D(&t,nullptr,&color)));
        REQUIRE(SUCCEEDED(device->CreateRenderTargetView(color.Get(),nullptr,&target)));
        t.BindFlags=0;t.Usage=D3D11_USAGE_STAGING;t.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
        REQUIRE(SUCCEEDED(device->CreateTexture2D(&t,nullptr,&staging)));
        t.Usage=D3D11_USAGE_DEFAULT;t.CPUAccessFlags=0;t.Format=DXGI_FORMAT_D24_UNORM_S8_UINT;
        t.BindFlags=D3D11_BIND_DEPTH_STENCIL;
        REQUIRE(SUCCEEDED(device->CreateTexture2D(&t,nullptr,&depth)));
        REQUIRE(SUCCEEDED(device->CreateDepthStencilView(depth.Get(),nullptr,&dsv)));
        const std::array<Vertex,3> verts{{{{-1,-1,.25f},{0,0,1},{0,0}},
                                         {{3,-1,.25f},{0,0,1},{1,0}},
                                         {{-1,3,.25f},{0,0,1},{0,1}}}};
        D3D11_BUFFER_DESC b{};b.ByteWidth=sizeof(verts);b.BindFlags=D3D11_BIND_VERTEX_BUFFER;b.Usage=D3D11_USAGE_IMMUTABLE;
        const D3D11_SUBRESOURCE_DATA data{verts.data(),0,0};
        REQUIRE(SUCCEEDED(device->CreateBuffer(&b,&data,&vertices)));
    }
    std::shared_ptr<Material> material(const json& desc, bool truncated=false)
    {
        return Material::load(device.Get(),desc,[&](const std::string& n){
            REQUIRE(n=="fixture.dxbc");
            return std::span{static_cast<const std::byte*>(code->GetBufferPointer()),code->GetBufferSize()-(truncated?1:0)};
        },[](const std::string&,bool)->ID3D11ShaderResourceView*{return nullptr;},places);
    }
    std::array<unsigned,4> draw(Material& material, Layer& layer,float inspect)
    {
        auto* c=ctx.Get();
        const float black[]{0,0,0,1};
        c->ClearRenderTargetView(target.Get(),black);
        c->ClearDepthStencilView(dsv.Get(),D3D11_CLEAR_DEPTH,1,0);
        const D3D11_VIEWPORT viewport{0,0,width,height,0,1};
        c->RSSetViewports(1,&viewport);c->OMSetDepthStencilState(nullptr,0);
        layer.prepare(dsv.Get());layer.open(c,dsv.Get());
        const UINT stride=sizeof(Vertex),offset=0;
        c->IASetVertexBuffers(0,1,vertices.GetAddressOf(),&stride,&offset);
        c->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        const glm::mat4 bone{1};
        Frame frame; frame.size={width,height};frame.bones={&bone,1};frame.clocks[2]=inspect;
        material.bind(c,frame);c->Draw(3,0);
        layer.composite(c,target.Get());c->OMSetRenderTargets(0,nullptr,nullptr);
        c->CopyResource(staging.Get(),color.Get());
        D3D11_MAPPED_SUBRESOURCE mapped{};
        REQUIRE(SUCCEEDED(c->Map(staging.Get(),0,D3D11_MAP_READ,0,&mapped)));
        const auto* pixel=static_cast<const std::uint8_t*>(mapped.pData)+mapped.RowPitch*(height/2)+(width/2)*4;
        const std::array<unsigned,4> result{pixel[0],pixel[1],pixel[2],pixel[3]};
        c->Unmap(staging.Get(),0);return result;
    }
};
json description()
{
    return {{"ps","fixture.dxbc"},{"twoSided",true},{"buffers",json::array({{{"slot",2},{"floats",{1.f,0.f,0.f,1.f}}}})},
        {"moves",json::array({{{"slot",2},{"on","inspect"},{"at",{0,1}},{"times",{0,1}},{"rows",{1.f,0.f,0.f,1.f}}}})}};
}
} // namespace

TEST_CASE("Game shader draws actual reflected DXBC and rewinds cosmetic effects")
{
    Scene scene;
    const auto material=scene.material(description());
    Layer layer(scene.device.Get());
    const auto red=scene.draw(*material,layer,-1);
    const auto green=scene.draw(*material,layer,1);
    const auto rewound=scene.draw(*material,layer,-1);
    CHECK(red[0]>120);CHECK(red[1]<red[0]/3);
    CHECK(green[1]>120);CHECK(green[0]<green[1]/3);
    CHECK(red==rewound);
}
TEST_CASE("Game shader rejects missing, duplicate and malformed bindings before use")
{
    Scene scene;
    auto d=description();d["buffers"]=json::array();
    CHECK_THROWS(scene.material(d));
    d=description();d["buffers"].push_back(d["buffers"][0]);
    CHECK_THROWS(scene.material(d));
    d=description();d["moves"][0]["times"]={0,0};
    CHECK_THROWS(scene.material(d));
    d=description();d["vs"]="unknown.dxbc";
    CHECK_THROWS(scene.material(d));
    CHECK_THROWS(scene.material(description(),true));
}

TEST_CASE("DXBC cache refuses malformed archives that merely have DXBC magic")
{
    namespace cache = av::vm::stock_cache;
    const auto path = std::filesystem::path(AV_TEST_SCRATCH) / "shader-cache" / "invalid.dxbc";
    std::error_code ec;
    std::filesystem::remove(path, ec);
    Microsoft::WRL::ComPtr<ID3DBlob> invalid;
    REQUIRE(SUCCEEDED(D3DCreateBlob(64, &invalid)));
    std::memset(invalid->GetBufferPointer(), 0, invalid->GetBufferSize());
    std::memcpy(invalid->GetBufferPointer(), "DXBC", 4);
    cache::write(path, invalid.Get());
    CHECK_FALSE(cache::read(path));
    CHECK_FALSE(std::filesystem::exists(path));
}
TEST_CASE("DXBC cache key separates the complete compilation contract")
{
    namespace cache = av::render::shader_cache;
    const cache::Request a{"float4 main():SV_Target{return 1;}", "test", "main", "ps_5_0", 0, 0};
    const auto original = cache::key(a, "compiler A");
    CHECK(original == cache::key(a, "compiler A"));
    CHECK(original != cache::key(a, "compiler B"));
    auto b = a;
    b.source = "float4 main():SV_Target{return 0;}";
    CHECK(original != cache::key(b, "compiler A"));
    b = a; b.label = "other";
    CHECK(original != cache::key(b, "compiler A"));
    b = a; b.entry = "different";
    CHECK(original != cache::key(b, "compiler A"));
    b = a; b.target = "vs_5_0";
    CHECK(original != cache::key(b, "compiler A"));
    b = a; b.flags1 = D3DCOMPILE_OPTIMIZATION_LEVEL3;
    CHECK(original != cache::key(b, "compiler A"));
    b = a; b.flags2 = 1;
    CHECK(original != cache::key(b, "compiler A"));
}

TEST_CASE("DXBC cache recompiles missing and corrupt files without altering shader bytecode")
{
    namespace cache = av::render::shader_cache;
    using Microsoft::WRL::ComPtr;
    const auto root = std::filesystem::path(AV_TEST_SCRATCH) / "shader-cache";
    const cache::Request request{"float4 main():SV_Target{return float4(1,0,0,1);}",
                                 "fixture", "main", "ps_5_0", D3DCOMPILE_OPTIMIZATION_LEVEL3};
    const auto path = cache::file_in(request, root);
    REQUIRE_FALSE(path.empty());
    std::error_code ec;
    std::filesystem::remove(path, ec);
    ComPtr<ID3DBlob> reference, cold, warm, recovered, errors;
    REQUIRE(SUCCEEDED(cache::compile(request, &reference, &errors, false)));
    REQUIRE(SUCCEEDED(cache::compile_in(request, root, &cold, &errors)));
    REQUIRE(std::filesystem::is_regular_file(path));
    REQUIRE(SUCCEEDED(cache::compile_in(request, root, &warm, &errors)));
    REQUIRE(reference->GetBufferSize() == cold->GetBufferSize());
    REQUIRE(cold->GetBufferSize() == warm->GetBufferSize());
    CHECK(std::memcmp(reference->GetBufferPointer(), cold->GetBufferPointer(), cold->GetBufferSize()) == 0);
    CHECK(std::memcmp(cold->GetBufferPointer(), warm->GetBufferPointer(), warm->GetBufferSize()) == 0);
    {
        std::fstream file(path, std::ios::binary | std::ios::in | std::ios::out);
        REQUIRE(file.good());
        file.seekg(-1, std::ios::end);
        char byte{};
        file.read(&byte, 1);
        byte = static_cast<char>(byte ^ 1);
        file.seekp(-1, std::ios::end);
        file.write(&byte, 1);
    }
    CHECK_FALSE(cache::read(path));
    REQUIRE(SUCCEEDED(cache::compile_in(request, root, &recovered, &errors)));
    REQUIRE(reference->GetBufferSize() == recovered->GetBufferSize());
    CHECK(std::memcmp(reference->GetBufferPointer(), recovered->GetBufferPointer(), recovered->GetBufferSize()) == 0);
    REQUIRE(cache::read(path));
    const auto other = root / "renamed.dxbc";
    std::filesystem::copy_file(path, other, std::filesystem::copy_options::overwrite_existing);
    CHECK_FALSE(cache::read(other));
    std::filesystem::remove(other, ec);
    std::filesystem::remove(path, ec);
}

TEST_CASE("DXBC cache compilation is optional for unwritable paths")
{
    namespace cache = av::render::shader_cache;
    const auto root = std::filesystem::path(AV_TEST_SCRATCH) / "shader-cache";
    std::filesystem::create_directories(root);
    const auto blocker = root / "not-a-directory";
    std::ofstream(blocker).put('x');
    const cache::Request request{"float4 main():SV_Target{return 1;}", "fixture", "main", "ps_5_0", 0};
    Microsoft::WRL::ComPtr<ID3DBlob> code, errors;
    CHECK(SUCCEEDED(cache::compile_in(request, blocker, &code, &errors)));
    CHECK(code);
    CHECK_FALSE(std::filesystem::exists(cache::file_in(request, blocker)));
    std::error_code ec;
    std::filesystem::remove(blocker, ec);
}

TEST_CASE("Game shader palettes keep exact rows without disabling explicit mip chains")
{
    Scene scene;
    constexpr char source[] = R"(
        Texture2D palette : register(t0);
        SamplerState pointSampler : register(s0);
        cbuffer Camera : register(b2) { float4 axes[3]; float4 inverseAxes[3]; };
        float4 main() : SV_Target {
            return palette.SampleLevel(pointSampler, float2(.5,.5), 1) *
                float4(axes[0].x, inverseAxes[0].x, 1, 1);
        })";
    ComPtr<ID3DBlob> error;
    REQUIRE(SUCCEEDED(D3DCompile(source, sizeof(source)-1, "palette", nullptr, nullptr, "main", "ps_5_0",
                                0, 0, scene.code.ReleaseAndGetAddressOf(), &error)));
    const std::uint32_t red[] = {255,255,255,255}, green = 65280;
    const D3D11_SUBRESOURCE_DATA pixels[] = {{red,8,0},{&green,4,0}};
    const D3D11_TEXTURE2D_DESC desc{2,2,2,1,DXGI_FORMAT_R8G8B8A8_UNORM,{1,0},D3D11_USAGE_IMMUTABLE,
                                    D3D11_BIND_SHADER_RESOURCE,0,0};
    ComPtr<ID3D11Texture2D> texture;
    ComPtr<ID3D11ShaderResourceView> view;
    REQUIRE(SUCCEEDED(scene.device->CreateTexture2D(&desc,pixels,&texture)));
    REQUIRE(SUCCEEDED(scene.device->CreateShaderResourceView(texture.Get(),nullptr,&view)));
    auto d = description();
    d.erase("moves");
    d["live"] = {{{"slot",2},{"register",0},{"value","viewAxes"}},
                 {{"slot",2},{"register",3},{"value","viewToWorld"}}};
    d["textures"] = {{{"slot",0},{"picture","palette.png"},{"nearest",true}}};
    Layer layer(scene.device.Get());
    for (bool mips : {false,true}) {
        if (mips) d["textures"][0]["mips"] = true;
        auto material=Material::load(scene.device.Get(),d,[&](const std::string&) {
            return std::span{static_cast<const std::byte*>(scene.code->GetBufferPointer()),scene.code->GetBufferSize()};
        },[&](const std::string&,bool){return view.Get();},places);
        auto pixel=scene.draw(*material,layer,-1);
        CHECK(pixel[mips ? 1 : 0] > 120);
        CHECK(pixel[mips ? 0 : 1] < 10);
    }
}
