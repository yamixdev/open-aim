#pragma once

#include <d3d11.h>
#include <glm/glm.hpp>
#include <nlohmann/json.hpp>
#include <array>
#include <cstddef>
#include <functional>
#include <memory>
#include <span>
#include <string>

namespace av::render::game_shader {

// Only local shader bytecode and material data supplied by an installed skin pack.
// Unknown vertex layouts and resources are rejected, not imitated with invented bindings.
struct Frame {
    glm::mat4 projection{1}, view_to_world{1};
    glm::vec2 size{1};
    glm::vec3 sun{0,1,0}, sun_light{}, ambient{1};
    float seconds{}, place{1};
    bool mirrored{};
    std::span<const glm::mat4> bones;
    std::array<float,17> clocks{-1,-1,-1,-1,-1,-1,-1,0,-1,-1,-1,-1,-1,-1,-1,-1,-1};
};
struct VertexPlaces {
    unsigned position{}, normal{}, uv{}, tangent{}, joints{}, weights{};
};

class Material {
public:
    using Bytes = std::function<std::span<const std::byte>(const std::string&)>;
    using Picture = std::function<ID3D11ShaderResourceView*(const std::string&,bool)>;
    static std::shared_ptr<Material> load(ID3D11Device*, const nlohmann::json&, const Bytes&, const Picture&, VertexPlaces);
    ~Material();
    void bind(ID3D11DeviceContext*, const Frame&);
    [[nodiscard]] bool transparent() const;
private:
    struct Impl;
    explicit Material(std::unique_ptr<Impl>);
    std::unique_ptr<Impl> impl_;
};

// HDR light with transmittance in alpha. The native backbuffer and depth are not replaced.
// Prepare before skipping the legacy material so allocation failure cannot leave holes.
class Layer {
public:
    explicit Layer(ID3D11Device*);
    ~Layer();
    void prepare(ID3D11DepthStencilView*);
    void open(ID3D11DeviceContext*, ID3D11DepthStencilView*);
    void composite(ID3D11DeviceContext*, ID3D11RenderTargetView*);
private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

} // namespace av::render::game_shader
