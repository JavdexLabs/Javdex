#pragma once
#include "renderConfig.h"
#include <algorithm>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <locale>
#include <random>
#include <sstream>
#include <vector>

namespace javdex {
struct VrView {
    enum Mode { flat, hemisphere, sphere } mode = flat;
    enum Layout { mono, left, top } layout = mono;
    double yaw = 0, pitch = 0;
    static constexpr double rad = 3.141592653589793 / 180;

    static VrView parse(const std::vector<std::string> &args) {
        VrView view;
        if (args.size() != 5) throw std::runtime_error("Invalid VR command");
        if (args[1] == "vr180") view.mode = hemisphere;
        else if (args[1] == "vr360") view.mode = sphere;
        else if (args[1] != "flat") throw std::runtime_error("Invalid VR projection");
        if (args[2] == "sbs") view.layout = left;
        else if (args[2] == "tb") view.layout = top;
        else if (args[2] != "mono") throw std::runtime_error("Invalid VR layout");
        auto angle = [](const std::string &text, double limit) {
            std::istringstream input(text); input.imbue(std::locale::classic());
            double value;
            if (!(input >> value) || !input.eof() || !std::isfinite(value) || std::abs(value) > limit)
                throw std::runtime_error("Invalid VR angle");
            return value;
        };
        view.yaw = angle(args[3], 180); view.pitch = angle(args[4], 90);
        return view;
    }
    // A 90-degree horizontal field of view gives a unit half-width at z=1.
    // Keep both far corners inside the front hemisphere even when tilted.
    VrView bounded(double aspectY) const {
        VrView view = *this;
        const double pole = std::max(0., 89 - std::atan(aspectY) / rad);
        view.pitch = std::clamp(pitch, -pole, pole);
        if (mode == hemisphere) {
            const double p = view.pitch * rad;
            const double edge = std::atan(std::max(0., std::cos(p) - aspectY * std::abs(std::sin(p)))) / rad;
            view.yaw = std::clamp(yaw, -edge, edge);
        }
        return view;
    }
    std::string softwareFilter() const {
        if (mode == flat) return {};
        std::string graph;
        if (layout == left) graph = "crop=iw/2:ih:0:0,";
        if (layout == top) graph = "crop=iw:ih/2:0:0,";
        graph += mode == hemisphere ? "v360=input=hequirect" : "v360=input=equirect";
        // Commands carry absolute angles. v360 otherwise multiplies each
        // rotation into the previous orientation, so yaw=0 cannot recenter.
        graph += ":output=flat:w=1280:h=720:h_fov=90:v_fov=58.7155:interp=linear:reset_rot=1:yaw=" +
            std::to_string(yaw) + ":pitch=" + std::to_string(pitch) + ",setsar=1";
        return "@javdexvr:lavfi=graph=%" + std::to_string(graph.size()) + "%" + graph + ":o=%9%threads=4,";
    }
};

// The bundled libmpv OpenGL renderer accepts MAIN hooks, but has no dynamic
// shader parameter API. Supply a single uniform when it binds our program.
// All GL entry points run on the platform's context-owning render thread.
class VrProjection {
    using UseProgram = void (*)(unsigned);
    using Location = int (*)(unsigned, const char *);
    using Uniform = void (*)(int, float, float, float, float);
    inline static thread_local UseProgram use = nullptr;
    inline static thread_local VrProjection *active = nullptr;
    Location location = nullptr;
    Uniform uniform = nullptr;
    RenderConfig config;
    VrView camera;
    std::filesystem::path directory;
    static void bind(unsigned program) {
        use(program);
        if (!active || !program) return;
        const int slot = active->location(program, "javdexVR");
        if (slot < 0) return;
        const auto &v = active->camera;
        active->uniform(slot, static_cast<float>(v.yaw * VrView::rad), static_cast<float>(v.pitch * VrView::rad),
            static_cast<float>(1 / (VrView::rad * (v.mode == VrView::sphere ? 360 : 180))), static_cast<float>(v.layout));
    }
public:
    VrView view;
    bool dirty = false;
    void initialize(const RenderConfig &options) {
        config = options;
        view = {}; dirty = false;
    }
    static void *resolve(void *ctx, const char *name) {
        auto &self = *static_cast<VrProjection *>(ctx);
        const auto &gl = self.config;
        auto address = gl.getProc(gl.glContext, name);
        if (!address || std::strcmp(name, "glUseProgram") != 0) return address;
        use = reinterpret_cast<UseProgram>(address);
        self.location = reinterpret_cast<Location>(gl.getProc(gl.glContext, "glGetUniformLocation"));
        self.uniform = reinterpret_cast<Uniform>(gl.getProc(gl.glContext, "glUniform4f"));
        return reinterpret_cast<void *>(&bind);
    }
    void begin(int width, int height) {
        if (view.mode == VrView::flat) return;
        camera = view.bounded(static_cast<double>(height) / width);
        active = this;
    }
    void end() { active = nullptr; }
    void clear() {
        if (directory.empty()) return;
        std::error_code ignored;
        std::filesystem::remove(directory / "view.glsl", ignored);
        std::filesystem::remove(directory, ignored);
        directory.clear();
    }
    ~VrProjection() { clear(); }
    std::string shader() {
        if (!location || !uniform || !use) throw std::runtime_error("VR shader uniforms unavailable");
        if (directory.empty()) {
            std::random_device random;
            auto path = std::filesystem::temp_directory_path() / ("javdex-vr-" + std::to_string(random()) + "-" + std::to_string(random()));
            if (!std::filesystem::create_directory(path)) throw std::runtime_error("Cannot create VR shader directory");
            directory = path;
            std::ofstream file(directory / "view.glsl", std::ios::binary);
            file << R"glsl(//!HOOK MAIN
//!BIND HOOKED
//!WIDTH OUTPUT.w
//!HEIGHT OUTPUT.h
//!DESC Javdex VR
uniform vec4 javdexVR;
vec4 hook() {
    vec2 xy = 2.0 * HOOKED_pos - 1.0;
    xy.y *= -target_size.y / target_size.x;
    float p = javdexVR.y;
    vec3 d = normalize(vec3(xy.x, xy.y*cos(p)+sin(p), cos(p)-xy.y*sin(p)));
    float lon = atan(d.x, d.z) + javdexVR.x;
    vec2 uv = vec2(lon * javdexVR.z + 0.5, 0.5 - asin(clamp(d.y,-1.0,1.0)) / 3.14159265);
    if (javdexVR.z < 0.2) uv.x = fract(uv.x);
    vec2 eye = vec2(javdexVR.w == 1.0 ? 0.5 : 1.0, javdexVR.w == 2.0 ? 0.5 : 1.0);
    return HOOKED_tex(clamp(uv * eye, HOOKED_pt * 0.5, eye - HOOKED_pt * 0.5));
}
)glsl";
            file.close();
            if (!file) throw std::runtime_error("Cannot write VR shader");
        }
        return (directory / "view.glsl").u8string();
    }
};
}
