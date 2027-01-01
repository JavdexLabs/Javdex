#pragma once
#include "coverFrame.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

// A disposable decoder with no display, external tracks, user scripts or resume state.
namespace javdex_cover {

struct FrameQuality {
    bool preferred;
    double score;
};

inline FrameQuality measure(const unsigned char *pixels, int width, int height, int stride) {
    // Area-average to a small luminance plane before measuring detail. A noisy
    // frame can score highly on edges, so check the median response as well.
    const int side = std::max(192, std::max(width, height));
    const int w = width * 192 / side, h = height * 192 / side;
    if (w < 12 || h < 12) return {false, 0};
    Bytes plane(w*h);
    double sum = 0, squares = 0;
    int clipped = 0;
    for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
            int acc = 0, count = 0;
            for (int j = y*height/h; j < (y+1)*height/h; ++j) {
                for (int i = x*width/w; i < (x+1)*width/w; ++i) {
                    const auto *p = pixels + j*stride + i*4;
                    acc += 54*p[0] + 183*p[1] + 19*p[2];
                    ++count;
                }
            }
            const int v = acc / (count*256);
            plane[y*w+x] = static_cast<unsigned char>(v);
            sum += v;
            squares += v*v;
            if (v < 12 || v > 243) ++clipped;
        }
    }
    const double n = w*h;
    const double variance = std::max(0.0, squares/n - (sum/n)*(sum/n));
    double edges = 0;
    int rough = 0;
    for (int y = 1; y < h-1; ++y) for (int x = 1; x < w-1; ++x) {
        const int p = y*w+x;
        const int v = 4*plane[p]-plane[p-1]-plane[p+1]-plane[p-w]-plane[p+w];
        edges += v*v;
        if (std::abs(v) >= 12) ++rough;
    }
    const int area = (w-2)*(h-2);
    const double contrast = std::sqrt(variance);
    const double sharpness = std::sqrt(edges/area);
    constexpr double minContrast = 15, minSharpness = 7;
    const bool preferred = clipped < n*0.9 && contrast >= minContrast &&
                           sharpness >= minSharpness && rough*2 < area;
    // Bound each contribution so isolated edges cannot outweigh clipping or noise.
    const double score = (1.0 - clipped/n + contrast/(contrast + minContrast) +
                          sharpness/(sharpness + minSharpness)) * (1.0 - double(rough)/area);
    return {preferred, score};
}

// Keep only the strongest fallback. A preferred frame ends the search immediately.
inline bool considerFrame(mpv_handle *player, Bytes &best, double &bestScore) {
    auto bytes=readFrame(player);
    if (bytes.empty()) return false;
    const int w=bytes[0]*256+bytes[1], h=bytes[2]*256+bytes[3];
    const auto quality=measure(bytes.data()+4,w,h,w*4);
    if (!quality.preferred && quality.score <= bestScore) return false;
    bestScore=quality.score;
    best.swap(bytes);
    return quality.preferred;
}

using Decoder = std::unique_ptr<mpv_handle, decltype(&mpv_terminate_destroy)>;
inline Decoder openDecoder(const std::string &path, bool interactive, bool probe=false, bool preview=false, bool note=false) {
    Decoder handle(mpv_create(), mpv_terminate_destroy);
    auto *m=handle.get();
    if (!m || path.empty()) return Decoder(nullptr,mpv_terminate_destroy);
    const char *options[][2] = {
        {"config","no"},{"tls-verify","yes"},{"load-scripts","no"},{"ytdl","no"},{"vo","null"},{"hwdec","no"},
        {"aid","no"},{"sid","no"},{"audio-display","no"},{"autoload-files","no"},{"access-references","no"},
        {"ordered-chapters","no"},{"demuxer","lavf"},{"demuxer-lavf-o","protocol_whitelist=none"},
        {"resume-playback","no"},{"save-position-on-quit","no"},{"pause","yes"},{"idle","yes"},
        {"vd-lavc-threads","2"},{"start","50%"},{"keep-open",interactive?"yes":"no"},{"hr-seek","yes"},{"cache","no"},
        {"demuxer-readahead-secs","0"},{"demuxer-max-bytes","1MiB"},
        {"vf","lavfi=[scale=w=min(1280\\,iw):h=min(1280\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2]"}
    };
    for (auto &option:options) {
        // Only cover selection starts halfway through the file.
        if ((probe || preview || note) && !strcmp(option[0],"start")) continue;
        if (probe && !strcmp(option[0],"vf")) continue;
        if ((preview || note) && !strcmp(option[0],"vf")) {
            if (mpv_set_option_string(m,"vf",note
                ? "lavfi=[scale=w=min(1920\\,iw):h=min(1920\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2]"
                : "lavfi=[scale=w=min(256\\,iw):h=min(256\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2]")<0)
                return Decoder(nullptr,mpv_terminate_destroy);
            continue;
        }
        if (mpv_set_option_string(m,option[0],option[1])<0) return Decoder(nullptr,mpv_terminate_destroy);
    }
    if (mpv_initialize(m)<0) return Decoder(nullptr,mpv_terminate_destroy);
    const char *load[]={"loadfile",path.c_str(),nullptr};
    if (mpv_command(m,load)<0) return Decoder(nullptr,mpv_terminate_destroy);
    return handle;
}

inline Bytes capture(const std::string &path) {
    // Leave time to return a candidate before the desktop's 15-second timeout.
    using Clock = std::chrono::steady_clock;
    const auto deadline = Clock::now() + std::chrono::seconds(12);
    auto handle=openDecoder(path,false);
    auto *m=handle.get();
    if (!m) return {};
    Bytes best;
    double bestScore = -1;
    for (const char *target:{"50","20","80","35","65","10","90"}) {
        if (Clock::now() >= deadline) break;
        if (strcmp(target,"50")) {
            const char *seek[]={"seek",target,"absolute-percent+exact",nullptr};
            if (mpv_command(m,seek)<0) break;
        }
        for (;;) {
            const double remaining = std::chrono::duration<double>(deadline - Clock::now()).count();
            if (remaining <= 0) return best;
            auto id=mpv_wait_event(m,std::min(4.0, remaining))->event_id;
            if (id==MPV_EVENT_PLAYBACK_RESTART) break;
            if (id==MPV_EVENT_NONE || id==MPV_EVENT_END_FILE || id==MPV_EVENT_SHUTDOWN) return best;
        }
        for (const auto *field:{"current-tracks/video/albumart","current-tracks/video/image"}) {
            int value=0;
            if (mpv_get_property(m,field,MPV_FORMAT_FLAG,&value)<0 || value) return {};
        }
        char *gamma=mpv_get_property_string(m,"video-params/gamma");
        const bool hdr=gamma && (!strcmp(gamma,"pq") || !strcmp(gamma,"hlg"));
        mpv_free(gamma);
        if (hdr) return {};
        if (considerFrame(m, best, bestScore)) break;
    }
    return best;
}
#ifdef JAVDEX_STANDALONE_PLAYBACK
inline bool validSource(const std::string &source) {
    if (source.empty() || source.find('\0')!=std::string::npos) return false;
    if (source[0]!='/') {
        const std::string prefix="http://127.0.0.1:";
        auto portEnd=source.find_first_not_of("0123456789",prefix.size());
        if (source.compare(0,prefix.size(),prefix) || portEnd==std::string::npos ||
            portEnd<=prefix.size() || portEnd>prefix.size()+5 || source[portEnd]!='/' ||
            source.find_first_not_of("0123456789abcdef",portEnd+1)!=portEnd+65 ||
            source.size()<=portEnd+66 || source[portEnd+65]!='/' ||
            source.find_first_of("/?#\\\r\n",portEnd+66)!=std::string::npos) return false;
    }
    return true;
}
inline bool validStreamSource(const std::string &file) {
    const auto start=file.rfind("https://",0)==0 ? 8u : file.rfind("http://",0)==0 ? 7u : 0u;
    return start && file.size()>start && file.find('\0')==std::string::npos &&
           file.find_first_of(" \r\n\t\\")==std::string::npos && file.find_first_of("/?#@",start)!=start &&
           file.find('@',start)>=file.find_first_of("/?#",start);
}
inline int run(bool stream=false) {
    std::string source((stream?131072u:4096u)+1,'\0');
    const auto len=std::fread(source.data(),1,source.size(),stdin);
    if (!len || len==source.size() || std::ferror(stdin)) return 2;
    source.resize(len);
    if (stream ? !validStreamSource(source) : !validSource(source)) return 2;
    const auto data=capture(source);
    return std::fwrite(data.data(),1,data.size(),stdout)==data.size()?0:1;
}
#else
inline napi_value read(napi_env env, napi_callback_info info) {
    size_t n=1,length=0;
    napi_value value;
    if (napi_get_cb_info(env,info,&n,&value,nullptr,nullptr)!=napi_ok || n!=1 ||
        napi_get_value_string_utf8(env,value,nullptr,0,&length)!=napi_ok || !length || length>131072) return nullptr;
    std::string path(length,'\0');
    if (napi_get_value_string_utf8(env,value,path.data(),length+1,&length)!=napi_ok) return nullptr;
    const auto data=capture(path);
    napi_value result;
    if (data.empty()) napi_get_null(env,&result);
    else if (napi_create_buffer_copy(env,data.size(),data.data(),nullptr,&result)!=napi_ok) return nullptr;
    return result;
}
#endif
}
