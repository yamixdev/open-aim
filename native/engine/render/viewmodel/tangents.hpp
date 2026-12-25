#pragma once

#include <glm/glm.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <span>
#include <vector>

// Angle-weighted tangent frames for meshes without authored tangents. The third
// axis in the existing viewmodel shader points against the texture's +v rows.
// A shared vertex spanning opposing UV orientations is deliberately left unset.
namespace av::render::tangents {

class Builder {
public:
    Builder(std::span<const glm::vec3> p, std::span<const glm::vec3> n,
            std::span<const glm::vec2> tex)
        : positions_(p), normals_(n), uv_(tex), along_(p.size(), glm::vec3{0}),
          orientation_(p.size(), 0) {}

    void add(std::span<const std::uint16_t> indices)
    {
        if (normals_.size() != positions_.size() || uv_.size() != positions_.size()) return;
        for (std::size_t i = 0; i + 2 < indices.size(); i += 3) {
            const std::uint16_t v[]{indices[i], indices[i + 1], indices[i + 2]};
            if (std::ranges::any_of(v, [&](auto index) { return index >= positions_.size(); })) continue;
            const auto e1 = positions_[v[1]] - positions_[v[0]];
            const auto e2 = positions_[v[2]] - positions_[v[0]];
            const auto d1 = uv_[v[1]] - uv_[v[0]], d2 = uv_[v[2]] - uv_[v[0]];
            const float area = d1.x * d2.y - d2.x * d1.y;
            if (!std::isfinite(area) || std::abs(area) < 1e-14f ||
                unit(glm::cross(e1, e2)) == glm::vec3{0}) continue;
            const float side = area < 0.f ? -1.f : 1.f;
            const auto tangent = unit((e1 * d2.y - e2 * d1.y) * side);
            const auto down = unit((e2 * d1.x - e1 * d2.x) * side);
            if (tangent == glm::vec3{0} || down == glm::vec3{0}) continue;
            for (int k = 0; k < 3; ++k) {
                const auto n = unit(normals_[v[k]]);
                if (n == glm::vec3{0}) continue;
                const float hand = glm::dot(glm::cross(n, tangent), down);
                if (!std::isfinite(hand) || std::abs(hand) < 1e-6f) continue;
                const auto p = unit(positions_[v[(k + 1) % 3]] - positions_[v[k]]);
                const auto q = unit(positions_[v[(k + 2) % 3]] - positions_[v[k]]);
                if (p == glm::vec3{0} || q == glm::vec3{0}) continue;
                const float angle = std::acos(std::clamp(glm::dot(p, q), -1.f, 1.f));
                orientation_[v[k]] |= hand > 0.f ? 1 : 2;
                along_[v[k]] += tangent * angle;
            }
        }
    }

    [[nodiscard]] glm::vec4 at(std::size_t i) const
    {
        if (i >= along_.size() || i >= normals_.size() || orientation_[i] == 0 || orientation_[i] == 3)
            return glm::vec4{0};
        const auto n = unit(normals_[i]);
        const auto t = unit(along_[i] - n * glm::dot(n, along_[i]));
        if (n == glm::vec3{0} || t == glm::vec3{0}) return glm::vec4{0};
        return {t, orientation_[i] == 1 ? -1.f : 1.f};
    }

private:
    static glm::vec3 unit(glm::vec3 v)
    {
        const float length = glm::length(v);
        return std::isfinite(length) && length > 1e-12f ? v / length : glm::vec3{0};
    }
    std::span<const glm::vec3> positions_, normals_;
    std::span<const glm::vec2> uv_;
    std::vector<glm::vec3> along_;
    std::vector<std::uint8_t> orientation_;
};

} // namespace av::render::tangents
