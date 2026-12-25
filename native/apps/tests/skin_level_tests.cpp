#include "av/core/json.hpp"
#include "av/core/skin_levels.hpp"

#include <doctest/doctest.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <set>

namespace {

namespace fs = std::filesystem;
namespace levels = av::skin_levels;
using levels::Part;
using nlohmann::json;
const fs::path source = AV_TEST_SOURCE_ROOT;

// Every test puts the shipped data back.
struct Restore {
    ~Restore()
    {
        levels::load(json::parse(R"({"skins": []})"));
        levels::mount(source);
        levels::choose("{}");
    }
};

const char* sample = R"({
  "stock": {"vandal": {"inspectClip": ["some-vandal"]}},
  "skins": [{
    "family": "test-vandal", "weapon": "vandal", "ids": ["test-red", "test-blue"], "base": ["test-red"],
    "levels": [
      {"item": null, "label": "Base look", "off": ["reloadClip", "fireSound", "fireFx", "banner", "somethingNew"],
       "rows": {"reload": [0, 2]}},
      {"item": "VFX", "label": "VFX", "off": ["reloadClip", "banner"]},
      {"item": "Finisher", "label": "Finisher"}
    ]
  }]
})";

struct FakeEffect {
    bool on_idle{}, on_fire{}, on_ads{}, on_equip{}, on_reload{}, on_inspect{};
};


}

TEST_CASE("Skin levels: the highest level is the default and other colours need it")
{
    const Restore restore;
    levels::load(json::parse(sample));
    levels::choose("{}");
    CHECK(levels::level("test-red") == 3);
    CHECK(levels::level_count("test-red") == 3);
    CHECK_FALSE(levels::locked("test-red", Part::banner));
    CHECK(levels::rows("test-red", Part::reload_sound) == nullptr);
    CHECK(levels::level("unknown") == 0);
    CHECK_FALSE(levels::locked("unknown", Part::banner));

    CHECK(levels::choose(R"({"test-vandal": 1, "gone": 2})"));
    CHECK(levels::level("test-red") == 1);
    CHECK(levels::locked("test-red", Part::reload_clip));
    CHECK(levels::locked("test-red", Part::fire_fx));
    CHECK(levels::locked("test-red", Part::banner));
    CHECK_FALSE(levels::locked("test-red", Part::equip_clip));
    REQUIRE(levels::rows("test-red", Part::reload_sound));
    CHECK(*levels::rows("test-red", Part::reload_sound) == std::vector<unsigned>{0, 2});
    CHECK(levels::rows("test-red", Part::inspect_sound) == nullptr);
    CHECK(levels::level("test-blue") == 3);
    CHECK_FALSE(levels::locked("test-blue", Part::banner));

    CHECK(levels::choose(R"({"test-vandal": 2})"));
    CHECK_FALSE(levels::locked("test-red", Part::fire_fx));
    CHECK(levels::locked("test-red", Part::reload_clip));
    CHECK(levels::choose(R"({"test-vandal": 99})"));
    CHECK(levels::level("test-red") == 3);
    CHECK(levels::choose(R"({"test-vandal": 1})"));
    CHECK_FALSE(levels::choose("not json"));
    CHECK(levels::level("test-red") == 3);
    CHECK(levels::choose(R"({"test-vandal": 1})"));
    CHECK(levels::choose("{}"));
    CHECK(levels::level("test-red") == 3);
    CHECK(levels::stock_inspect("vandal") == std::vector<std::string>{"some-vandal"});
    CHECK(levels::weapon("test-blue") == "vandal");

    // A broken file leaves the loaded data alone.
    CHECK_THROWS(levels::load(json::parse(R"({"skins": [{"family": "x"}]})")));
    CHECK(levels::level("test-red") == 3);
}

TEST_CASE("Skin levels: a level with a look of its own answers for that pack")
{
    const Restore restore;
    levels::load(json::parse(R"({"skins": [{
        "family": "neo-vandal", "weapon": "vandal", "ids": ["neo-vandal-standard", "neo-vandal-gold"],
        "base": ["neo-vandal-standard"],
        "levels": [
          {"label": "Base look", "off": ["reloadClip", "reloadSound", "banner"], "look": "neo-vandal-lv2",
           "lookOff": ["reloadClip", "banner"]},
          {"label": "Animation", "off": ["banner"], "rows": {"reload": [1]}, "look": "neo-vandal-lv2",
           "lookOff": ["banner"]},
          {"label": "Transformation"}
        ]}]})"));
    levels::choose("{}");
    CHECK(levels::look("neo-vandal-standard").empty());
    CHECK(levels::level("neo-vandal-lv2") == 2); // on its own: the highest level it shows
    CHECK(levels::look("unknown").empty());
    CHECK(levels::owner("unknown") == "unknown");

    levels::choose(R"({"neo-vandal": 1})");
    CHECK(levels::look("neo-vandal-standard") == "neo-vandal-lv2");
    CHECK(levels::look("neo-vandal-gold").empty()); // other colours need the top level
    CHECK(levels::look("neo-vandal-lv2").empty());
    CHECK(levels::owner("neo-vandal-lv2") == "neo-vandal-standard");
    CHECK(levels::owner("neo-vandal-gold") == "neo-vandal-gold");
    CHECK(levels::level("neo-vandal-lv2") == 1);
    CHECK(levels::locked("neo-vandal-lv2", Part::reload_clip));
    CHECK_FALSE(levels::locked("neo-vandal-lv2", Part::reload_sound));
    CHECK(levels::locked("neo-vandal-standard", Part::reload_sound)); // still true without the pack
    CHECK(levels::weapon("neo-vandal-lv2") == "vandal");

    levels::choose(R"({"neo-vandal": 2})");
    CHECK_FALSE(levels::locked("neo-vandal-lv2", Part::reload_clip));
    CHECK(levels::locked("neo-vandal-lv2", Part::banner));
    CHECK(levels::rows("neo-vandal-lv2", Part::reload_sound) == nullptr);
    CHECK(levels::rows("neo-vandal-standard", Part::reload_sound) != nullptr);
    levels::choose(R"({"neo-vandal": 3})");
    CHECK(levels::look("neo-vandal-standard").empty());
}

TEST_CASE("Skin levels: locked effects do not start and empty ones are dropped")
{
    const Restore restore;
    levels::load(json::parse(sample));
    levels::choose(R"({"test-vandal": 1})");
    std::vector<FakeEffect> effects{{.on_fire = true}, {.on_idle = true, .on_fire = true},
                                    {.on_ads = true}, {}};
    auto untouched = effects;
    levels::gate_effects("test-blue", untouched);
    CHECK(untouched.size() == 4);
    levels::gate_effects("test-red", effects);
    REQUIRE(effects.size() == 2);
    CHECK(effects[0].on_idle);
    CHECK_FALSE(effects[0].on_fire);
    CHECK(effects[1].on_ads);
}

TEST_CASE("Skin levels: a level without the finisher drops finisher-only effects")
{
    struct FinisherEffect {
        bool on_idle{}, on_fire{}, on_ads{}, on_equip{}, on_reload{}, on_inspect{}, on_finisher{};
    };
    const Restore restore;
    levels::load(json::parse(R"({"skins": [{
        "family": "fin-vandal", "weapon": "vandal", "ids": ["fin-red"], "base": ["fin-red"],
        "levels": [{"item": null, "label": "Base look", "off": ["fireFx", "finisher"]},
                   {"item": "Animation", "label": "Animation", "off": ["finisher"]},
                   {"item": "Finisher", "label": "Finisher"}]}]})"));
    const std::vector<FinisherEffect> all{{.on_finisher = true}, {.on_idle = true, .on_finisher = true}, {}};
    levels::choose(R"({"fin-vandal": 3})");
    auto full = all;
    levels::gate_effects("fin-red", full);
    CHECK(full.size() == 3);
    CHECK(full[0].on_finisher);
    // Level 2 only lacks the finisher: its effects go, everything else (even untriggered
    // material effects) stays.
    levels::choose(R"({"fin-vandal": 2})");
    auto two = all;
    levels::gate_effects("fin-red", two);
    REQUIRE(two.size() == 2);
    CHECK(two[0].on_idle);
    CHECK_FALSE(two[0].on_finisher);
    levels::choose(R"({"fin-vandal": 1})");
    auto one = all;
    levels::gate_effects("fin-red", one);
    REQUIRE(one.size() == 1);
    CHECK(one[0].on_idle);
}

TEST_CASE("Skin levels: kill effects follow the killFx part")
{
    struct KillEffect {
        bool on_idle{}, on_fire{}, on_ads{}, on_equip{}, on_reload{}, on_inspect{}, on_finisher{}, on_kill{};
    };
    const Restore restore;
    levels::load(json::parse(R"({"skins": [{
        "family": "kill-vandal", "weapon": "vandal", "ids": ["kill-red"], "base": ["kill-red"],
        "levels": [{"item": null, "label": "Base look", "off": ["fireFx", "killFx"]},
                   {"item": "VFX", "label": "VFX"}]}]})"));
    const std::vector<KillEffect> all{{.on_kill = true}, {.on_idle = true, .on_kill = true}, {.on_finisher = true}};
    levels::choose(R"({"kill-vandal": 2})");
    auto full = all;
    levels::gate_effects("kill-red", full);
    REQUIRE(full.size() == 3);
    CHECK(full[0].on_kill);
    levels::choose(R"({"kill-vandal": 1})");
    auto one = all;
    levels::gate_effects("kill-red", one);
    REQUIRE(one.size() == 2);
    CHECK(one[0].on_idle);
    CHECK_FALSE(one[0].on_kill);
    CHECK(one[1].on_finisher);
    CHECK(levels::part("killFx") == levels::Part::kill_fx);
    CHECK(levels::part("topFrag") == levels::Part::top_frag);
    CHECK_FALSE(levels::part("nope"));
}

TEST_CASE("Skin levels: the shipped data is complete and only ever unlocks")
{
    const Restore restore;
    const auto document = av::read_json(source / "data/skins/levels.json");
    levels::load(document);
    levels::choose("{}");
    std::set<std::string> seen;
    for (const auto& skin : document.at("skins")) {
        const auto family = skin.at("family").get<std::string>();
        CAPTURE(family);
        const auto& list = skin.at("levels");
        CHECK(list.size() >= 1);
        CHECK(list.size() <= 5);
        CHECK_FALSE(list.back().contains("off"));
        CHECK_FALSE(list.back().contains("rows"));
        CHECK_FALSE(skin.at("base").empty());
        for (const auto& id : skin.at("base"))
            CHECK(std::ranges::find(skin.at("ids"), id) != skin.at("ids").end());
        for (const auto& id : skin.at("ids")) CHECK(seen.insert(id.get<std::string>()).second);
        std::set<std::string> before;
        for (std::size_t i = 0; i < list.size(); ++i) {
            CHECK_FALSE(list[i].at("label").get<std::string>().empty());
            std::set<std::string> off;
            for (const auto& name : list[i].value("off", json::array())) off.insert(name.get<std::string>());
            if (i) CHECK(std::ranges::includes(before, off));
            before = std::move(off);
        }
    }
    CHECK(seen.size() > 50);
    // Gaia's Vengeance Vandal: effects and banner come with the later levels.
    CHECK(levels::choose(R"({"gaias-vengeance-vandal-all": 1})"));
    CHECK(levels::locked("gaias-vengeance-vandal-all-standard", Part::fire_fx));
    CHECK(levels::locked("gaias-vengeance-vandal-all-standard", Part::banner));
}


TEST_CASE("Skin levels: production mount falls back to highest when a lower pack is not installed")
{
    const Restore restore;
    const auto root=fs::path(AV_TEST_SCRATCH)/"level-pack-fixture";
    fs::create_directories(root/"data/skins");
    fs::create_directories(root/"content/viewmodels");
    const auto file=root/"data/skins/levels.json";
    std::ofstream(file) << R"({"skins":[{"family":"local-fixture","weapon":"vandal","ids":["fixture-skin"],"base":["fixture-skin"],"levels":[{"look":"fixture-lower","off":["banner"],"lookOff":["banner"]},{}]}]})";
    const auto pack=root/"content/viewmodels/fixture-lower.pack";
    fs::remove(pack);
    levels::mount(root);
    levels::choose(R"({"local-fixture":1})");
    CHECK(levels::level("fixture-skin")==2);
    CHECK(levels::look("fixture-skin").empty());
    // A nonempty placeholder represents discovery only, not a renderable asset.
    std::ofstream(pack) << "fixture pack presence";
    levels::mount(root);
    levels::choose(R"({"local-fixture":1})");
    CHECK(levels::level("fixture-skin")==1);
    CHECK(levels::look("fixture-skin")=="fixture-lower");
    CHECK(levels::locked("fixture-lower",Part::banner));
    fs::remove(pack);
}
