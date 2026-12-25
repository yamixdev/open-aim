#include "av/core/skin_levels.hpp"

#include "av/core/json.hpp"
#include "av/core/file_layers.hpp"
#include "av/core/path_text.hpp"
#include "av/core/log.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <bitset>
#include <cstdlib>
#include <deque>
#include <map>
#include <utility>

namespace av::skin_levels {
namespace {

constexpr auto part_count = static_cast<std::size_t>(Part::count);
constexpr std::array<std::string_view, part_count> part_names{
    "equipClip", "equipSound", "equipFx", "reloadClip", "reloadSound", "reloadFx",
    "inspectClip", "inspectSound", "inspectFx", "fireClip", "fireSound", "fireFx",
    "idleClip", "banner", "finisher", "killFx", "counter", "topFrag"};

struct Rules {
    std::bitset<part_count> off;
    bool unknown{};
    std::map<Part, std::vector<unsigned>> rows;
};

struct Level {
    Rules own;         // measured against the skin's top level
    std::string look;  // pack that shows this level, empty: the skin's own
    Rules with_look;   // measured against that pack
};

struct Family {
    std::string weapon;
    std::vector<Level> levels;
    std::vector<bool> supported;
    std::atomic<int> chosen{0}; // 0: the highest level
    std::string first;          // the colour the lower levels belong to
};

struct Entry {
    Family* family{};
    bool base{};
    int look{}; // this id is a look: the highest level it shows
};

struct Catalog {
    std::deque<Family> families;
    std::map<std::string, Family*, std::less<>> names;
    std::map<std::string, Entry, std::less<>> skins;
    std::map<std::string, std::vector<std::string>, std::less<>> inspect;
};

Catalog& catalog()
{
    static Catalog value;
    return value;
}

const Entry* find(std::string_view skin)
{
    const auto it = catalog().skins.find(skin);
    return it == catalog().skins.end() ? nullptr : &it->second;
}

const Rules* current(std::string_view skin, int override_level = 0)
{
    const auto number = override_level ? override_level : level(skin);
    if (!number) return nullptr;
    const auto* entry = find(skin);
    if (!entry || number<1 || number>static_cast<int>(entry->family->levels.size())) return nullptr;
    const auto& now = entry->family->levels[static_cast<std::size_t>(number - 1)];
    return entry->look ? &now.with_look : &now.own;
}

Rules read_rules(const nlohmann::json& item, const char* off, const char* rows)
{
    Rules result;
    for (const auto& name : item.value(off, nlohmann::json::array())) {
        const auto part = std::ranges::find(part_names, name.get<std::string>());
        if (part != part_names.end())
            result.off.set(static_cast<std::size_t>(part - part_names.begin()));
        else result.unknown=true;
    }
    if (const auto found = item.find(rows); found != item.end()) {
        for (const auto& [action, list] : found->items()) {
            const auto part = action == "reload" ? Part::reload_sound : Part::inspect_sound;
            result.rows[part] = list.get<std::vector<unsigned>>();
        }
    }
    return result;
}

}

void load(const nlohmann::json& document)
{
    // Parse everything first: a broken file must not leave half a catalog.
    Catalog next;
    const auto& skins=document.at("skins");
    if (!skins.is_array() || skins.size()>1024) throw std::runtime_error("Invalid skin level catalog");
    for (const auto& skin : skins) {
        auto& family = next.families.emplace_back();
        family.weapon = skin.at("weapon").get<std::string>();
        for (const auto& item : skin.at("levels")) {
            auto& level = family.levels.emplace_back();
            level.own = read_rules(item, "off", "rows");
            level.look = item.value("look", std::string{});
            if (!level.look.empty()) level.with_look = read_rules(item, "lookOff", "lookRows");
        }
        if (family.levels.empty() || family.levels.size()>9) throw std::runtime_error("Invalid skin level count");
        family.supported.assign(family.levels.size(),true);
        const auto valid_id=[](std::string_view id) { return !id.empty() && id.size()<=64 &&
            id.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_-")==id.npos; };
        const auto family_id=skin.at("family").get<std::string>();
        if(!valid_id(family_id) || !valid_id(family.weapon) || !next.names.emplace(family_id,&family).second)
            throw std::runtime_error("Invalid or duplicate skin family");
        const auto base = skin.at("base").get<std::vector<std::string>>();
        for (const auto& id : skin.at("ids")) {
            const auto name = id.get<std::string>();
            if (!valid_id(name) || !next.skins.emplace(name, Entry{&family, std::ranges::find(base, name) != base.end()}).second)
                throw std::runtime_error("Invalid or duplicate level skin ID");
        }
        if (!base.empty()) family.first = base.front();
        for (std::size_t i = 0; i < family.levels.size(); ++i) {
            if (const auto& name = family.levels[i].look; !name.empty())
                {
                    if (!valid_id(name)) throw std::runtime_error("Invalid level pack ID");
                    const auto prior=next.skins.find(name);
                    if (prior!=next.skins.end() && prior->second.family!=&family)
                        throw std::runtime_error("Level pack is shared by unrelated families");
                    next.skins.insert_or_assign(name, Entry{&family, true, static_cast<int>(i) + 1});
                }
        }
    }
    if (const auto stock = document.find("stock"); stock != document.end()) {
        for (const auto& [gun, value] : stock->items())
            next.inspect[gun] = value.value("inspectClip", std::vector<std::string>{});
    }
    auto& live = catalog();
    live.skins.clear();
    live.names.clear();
    live.families.swap(next.families); // a deque swap keeps the addresses
    live.names.swap(next.names);
    live.skins.swap(next.skins);
    live.inspect.swap(next.inspect);
}

std::filesystem::path look_pack(const std::filesystem::path& root, std::string_view id)
{
    namespace fs = std::filesystem;
    if (id.empty() || id.size() > 64 || id.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_-") != id.npos) return {};
    const auto filename=std::string(id)+".pack";
    const auto present=[](const fs::path& path) {
        std::error_code ec;
        return fs::is_regular_file(path,ec) && fs::file_size(path,ec)>0 && !ec;
    };
    const auto configured=env_path("AIMVAL_CONTENT");
    if (!configured.empty() && present(configured/"viewmodels"/filename)) return configured/"viewmodels"/filename;
    const auto layers=FileLayers::upward(root);
    for (const char* folder : {"content/aim-viewmodel","content/viewmodels"}) {
        const auto relative=fs::path(folder)/filename;
        if (const auto local=layers.resolve(relative); local && present(*local)) return *local;
        for (auto dir=root; !dir.empty(); dir=dir.parent_path()) {
            if (present(dir/relative)) return dir/relative;
            const auto packed=pack_root(dir)/"viewmodels"/filename;
            if (present(packed)) return packed;
            if (dir==dir.root_path()) break;
        }
    }
    return {};
}

void mount(const std::filesystem::path& root)
{
    const auto file = root / "data/skins/levels.json";
    std::error_code error;
    if (!std::filesystem::is_regular_file(file, error)) return;
    try {
        load(read_json(file));
        // Lower levels are offered only when the explicit look is present, and when its
        // remaining restrictions can be represented by this engine. Never guess a model.
        for (auto& family : catalog().families) {
            for(std::size_t i=0;i+1<family.levels.size();++i) {
                const auto& level=family.levels[i];
                const auto& rules=level.look.empty()?level.own:level.with_look;
                bool supported=!level.look.empty() && !look_pack(root,level.look).empty() && rules.rows.empty() && !rules.unknown;
                for(unsigned n=0;n<static_cast<unsigned>(Part::count);++n) {
                    if(!rules.off[n]) continue;
                    const auto p=static_cast<Part>(n);
                    supported &= p==Part::banner || p==Part::finisher ||
                        p==Part::equip_sound || p==Part::reload_sound || p==Part::inspect_sound || p==Part::fire_sound ||
                        p==Part::equip_fx || p==Part::reload_fx || p==Part::inspect_fx || p==Part::fire_fx;
                }
                family.supported[i]=supported;
            }
        }
        // Dev aid for test pictures: AIMVAL_SKIN_LEVELS={"family": level}. The host sets the real choice later.
        if (const auto* wanted = std::getenv("AIMVAL_SKIN_LEVELS"); wanted && *wanted) choose(wanted);
    } catch (const std::exception& problem) {
        log(LogLevel::warning, std::string("Skin levels not available: ") + problem.what());
    }
}

std::optional<Part> part(std::string_view name)
{
    const auto it = std::ranges::find(part_names, name);
    if (it == part_names.end()) return std::nullopt;
    return static_cast<Part>(it - part_names.begin());
}

bool choose(std::string_view text)
{
    const auto wanted = nlohmann::json::parse(text, nullptr, false);
    const bool valid = wanted.is_object();
    for (auto& [name, family] : catalog().names) {
        int number = 0;
        if (valid) {
            if (const auto it = wanted.find(name); it != wanted.end() && it->is_number_integer())
                {
                    const auto n=it->get<double>();
                    if (n>=1 && n<=static_cast<double>(family->levels.size())) number=static_cast<int>(n);
                    else if (n>0) number=static_cast<int>(family->levels.size());
                    if (number && !family->supported[static_cast<std::size_t>(number-1)]) number=0;
                }
        }
        family->chosen = number;
    }
    return valid;
}

int level_count(std::string_view skin)
{
    const auto* entry = find(skin);
    return entry ? static_cast<int>(entry->family->levels.size()) : 0;
}

int level(std::string_view skin)
{
    const auto* entry = find(skin);
    if (!entry) return 0;
    const int chosen = entry->base ? entry->family->chosen.load() : 0;
    if (entry->look) {
        const auto& levels = entry->family->levels;
        return chosen && levels[static_cast<std::size_t>(chosen - 1)].look == skin ? chosen : entry->look;
    }
    return chosen ? chosen : static_cast<int>(entry->family->levels.size());
}

std::string_view look(std::string_view skin)
{
    const auto number = level(skin);
    if (!number || find(skin)->look) return {};
    return find(skin)->family->levels[static_cast<std::size_t>(number - 1)].look;
}

std::string_view owner(std::string_view skin)
{
    const auto* entry = find(skin);
    return entry && entry->look ? std::string_view(entry->family->first) : skin;
}

bool locked(std::string_view skin, Part part) { return locked_at(skin,0,part); }

bool locked_at(std::string_view skin, int selected_level, Part part)
{
    const auto* now = current(skin,selected_level);
    return now && part!=Part::count && now->off.test(static_cast<std::size_t>(part));
}

const std::vector<unsigned>* rows(std::string_view skin, Part sound)
{
    const auto* now = current(skin);
    if (!now) return nullptr;
    const auto it = now->rows.find(sound);
    return it == now->rows.end() ? nullptr : &it->second;
}

const std::vector<std::string>& stock_inspect(std::string_view weapon)
{
    static const std::vector<std::string> none;
    const auto it = catalog().inspect.find(weapon);
    return it == catalog().inspect.end() ? none : it->second;
}

std::string_view weapon(std::string_view skin)
{
    const auto* entry = find(skin);
    return entry ? std::string_view(entry->family->weapon) : std::string_view{};
}

}
