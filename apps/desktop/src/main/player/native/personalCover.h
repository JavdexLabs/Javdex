#pragma once
#include <mpv/client.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

// A disposable decoder with no display, external tracks, user scripts or resume state.
namespace javdex_cover {
using Bytes = std::vector<unsigned char>;
inline bool usable(const unsigned char *pixels, int width, int height, int stride) {
    // Area-average to a small luminance plane before measuring detail. A noisy
    // frame can score highly on edges, so check the median response as well.
    const int side = std::max(192, std::max(width, height));
    const int w = width * 192 / side, h = height * 192 / side;
    if (w < 12 || h < 12) return false;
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
    if (clipped >= n*0.9 || squares/n - (sum/n)*(sum/n) < 225) return false;
    double edges = 0;
    int rough = 0;
    for (int y = 1; y < h-1; ++y) for (int x = 1; x < w-1; ++x) {
        const int p = y*w+x;
        const int v = 4*plane[p]-plane[p-1]-plane[p+1]-plane[p-w]-plane[p+w];
        edges += v*v;
        if (std::abs(v) >= 12) ++rough;
    }
    const int area = (w-2)*(h-2);
    return edges >= 49*area && rough*2 < area;
}

inline Bytes readFrame(mpv_handle *player) {
    const char *cmd[] = {"screenshot-raw", "video", "rgba", nullptr};
    mpv_node result{};
    if (mpv_command_ret(player, cmd, &result) < 0) return {};
    const std::unique_ptr<mpv_node, decltype(&mpv_free_node_contents)> release(&result, mpv_free_node_contents);
    if (result.format != MPV_FORMAT_NODE_MAP) return {};
    int64_t w=0,h=0,stride=0;
    mpv_byte_array *data=nullptr;
    const auto *fields=result.u.list;
    for (int i=0; i<fields->num; ++i) {
        const auto &v=fields->values[i];
        const auto *key=fields->keys[i];
        if (v.format==MPV_FORMAT_INT64) {
            if (!strcmp(key,"w")) w=v.u.int64;
            if (!strcmp(key,"h")) h=v.u.int64;
            if (!strcmp(key,"stride")) stride=v.u.int64;
        } else if (!strcmp(key,"data") && v.format==MPV_FORMAT_BYTE_ARRAY) data=v.u.ba;
    }
    if (!data || w<=0 || h<=0 || w>1280 || h>1280 || stride<w*4 || stride>16384 ||
        data->size < static_cast<size_t>((h-1)*stride+w*4)) return {};
    auto *src=static_cast<const unsigned char *>(data->data);
    if (!usable(src, static_cast<int>(w), static_cast<int>(h), static_cast<int>(stride))) return {};
    Bytes bytes(4+w*h*4);
    bytes[0]=w>>8; bytes[1]=w&255; bytes[2]=h>>8; bytes[3]=h&255;
    for (int y=0;y<h;++y) std::memcpy(bytes.data()+4+w*4*y,src+stride*y,w*4);
    return bytes;
}

inline Bytes capture(const std::string &path) {
    std::unique_ptr<mpv_handle, decltype(&mpv_terminate_destroy)> handle(mpv_create(), mpv_terminate_destroy);
    auto *m=handle.get();
    if (!m || path.empty()) return {};
    const char *options[][2] = {
        {"config","no"},{"load-scripts","no"},{"ytdl","no"},{"vo","null"},{"hwdec","no"},
        {"aid","no"},{"sid","no"},{"audio-display","no"},{"autoload-files","no"},{"access-references","no"},
        {"ordered-chapters","no"},{"demuxer","lavf"},{"demuxer-lavf-o","protocol_whitelist=none"},
        {"resume-playback","no"},{"save-position-on-quit","no"},{"pause","yes"},{"idle","yes"},
        {"vd-lavc-threads","2"},{"start","50%"},{"hr-seek","yes"},{"cache","no"},
        {"demuxer-readahead-secs","0"},{"demuxer-max-bytes","1MiB"},
        {"vf","lavfi=[scale=w=min(1280\\,iw):h=min(1280\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2]"}
    };
    for (auto &option:options) if (mpv_set_option_string(m,option[0],option[1])<0) return {};
    if (mpv_initialize(m)<0) return {};
    const char *load[]={"loadfile",path.c_str(),nullptr};
    if (mpv_command(m,load)<0) return {};
    for (const char *target:{"50","20","80"}) {
        if (strcmp(target,"50")) {
            const char *seek[]={"seek",target,"absolute-percent+exact",nullptr};
            if (mpv_command(m,seek)<0) break;
        }
        for (;;) {
            auto id=mpv_wait_event(m,4)->event_id;
            if (id==MPV_EVENT_PLAYBACK_RESTART) break;
            if (id==MPV_EVENT_NONE || id==MPV_EVENT_END_FILE || id==MPV_EVENT_SHUTDOWN) return {};
        }
        for (const auto *field:{"current-tracks/video/albumart","current-tracks/video/image"}) {
            int value=0;
            if (mpv_get_property(m,field,MPV_FORMAT_FLAG,&value)<0 || value) return {};
        }
        char *gamma=mpv_get_property_string(m,"video-params/gamma");
        const bool hdr=gamma && (!strcmp(gamma,"pq") || !strcmp(gamma,"hlg"));
        mpv_free(gamma);
        if (hdr) return {};
        auto frame=readFrame(m);
        if (!frame.empty()) return frame;
    }
    return {};
}
#ifdef JAVDEX_STANDALONE_PLAYBACK
inline int run() {
    char path[4097];
    size_t len=std::fread(path,1,sizeof(path),stdin);
    if (!len || len==sizeof(path) || std::memchr(path,0,len)) return 2;
    const std::string source(path,len);
    if (path[0]!='/') {
        const std::string prefix="http://127.0.0.1:";
        auto portEnd=source.find_first_not_of("0123456789",prefix.size());
        if (source.compare(0,prefix.size(),prefix) || portEnd==std::string::npos ||
            portEnd<=prefix.size() || portEnd>prefix.size()+5 || source[portEnd]!='/' ||
            source.find_first_not_of("0123456789abcdef",portEnd+1)!=portEnd+65 ||
            source.size()<=portEnd+66 || source[portEnd+65]!='/' ||
            source.find_first_of("/?#\\\r\n",portEnd+66)!=std::string::npos) return 2;
    }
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
