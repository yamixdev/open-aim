#include "../../engine/render/viewmodel/tangents.hpp"

#include <doctest/doctest.h>
#include <array>
#include <limits>

using av::render::tangents::Builder;

namespace {
void near(glm::vec3 a, glm::vec3 b)
{
    for (int k = 0; k < 3; ++k)
        CHECK(a[k] == doctest::Approx(b[k]).epsilon(1e-4));
}
constexpr std::array<std::uint16_t, 6> square{0, 1, 2, 2, 1, 3};
} // namespace

TEST_CASE("Generated tangents follow the texture u axis and its mirrored islands")
{
    const std::array<glm::vec3, 4> p{{{0, 0, 0}, {1, 0, 0}, {0, -1, 0}, {1, -1, 0}}};
    const std::array<glm::vec3, 4> n{{{0, 0, 1}, {0, 0, 1}, {0, 0, 1}, {0, 0, 1}}};
    for (const float side : {1.f, -1.f}) {
        const std::array<glm::vec2, 4> uv{{{0, 0}, {side, 0}, {0, 1}, {side, 1}}};
        Builder frame(p, n, uv);
        frame.add(square);
        for (std::size_t i = 0; i < p.size(); ++i) {
            const auto t = frame.at(i);
            near(glm::vec3{t}, {side, 0, 0});
            near(glm::cross(n[i], glm::vec3{t}) * t.w, {0, 1, 0});
        }
    }
}

TEST_CASE("Generated tangents handle tilted normals and unusable input")
{
    const std::array<glm::vec3, 4> p{{{0,0,0},{1,0,0},{0,-1,0},{1,-1,0}}};
    const auto lean = glm::normalize(glm::vec3{.5f, 0, 1});
    const std::array<glm::vec3, 4> n{{lean, lean, lean, lean}};
    const std::array<glm::vec2, 4> uv{{{0,0},{1,0},{0,1},{1,1}}}, flat{};
    Builder frame(p,n,uv);
    frame.add(square);
    CHECK(glm::dot(glm::vec3{frame.at(0)}, lean) == doctest::Approx(0).epsilon(1e-4));
    CHECK(glm::length(glm::vec3{frame.at(0)}) == doctest::Approx(1));
    Builder none(p,n,flat);
    none.add(square);
    REQUIRE(none.at(1) == glm::vec4{0});
    auto bad = uv;
    bad[1].x = std::numeric_limits<float>::quiet_NaN();
    Builder invalid(p,n,bad);
    invalid.add(square);
    CHECK(invalid.at(0) == glm::vec4{0});
    constexpr std::array<std::uint16_t, 3> oob{0,1,100};
    invalid.add(oob);
    CHECK(invalid.at(0) == glm::vec4{0});
    const std::array<glm::vec3, 4> zero{};
    Builder badNormal(p,zero,uv);
    badNormal.add(square);
    CHECK(badNormal.at(0) == glm::vec4{0});
}

TEST_CASE("Generated tangents do not average opposite handedness at a shared vertex")
{
    // Same +u direction and opposite +v; simply averaging T and B could return a false frame.
    const std::array<glm::vec3, 5> p{{{0,0,0},{1,0,0},{0,-1,0},{2,0,0},{0,2,0}}};
    const std::array<glm::vec3, 5> n{{{0,0,1},{0,0,1},{0,0,1},{0,0,1},{0,0,1}}};
    const std::array<glm::vec2, 5> uv{{{0,0},{1,0},{0,1},{1,0},{0,1}}};
    constexpr std::array<std::uint16_t, 6> tris{0,1,2,0,3,4};
    Builder frame(p,n,uv);
    frame.add(tris);
    CHECK(frame.at(0) == glm::vec4{0});
    CHECK(frame.at(1).w == 1.f);
    CHECK(frame.at(3).w == -1.f);
}
