#pragma once
#include <mpv/client.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

namespace javdex_cover {
using Bytes = std::vector<unsigned char>;

// The renderer never sees a native pointer. Copy a bounded RGBA frame while
// the screenshot-raw reply is alive. Active playback may be full resolution.
inline Bytes copyFrame(const mpv_node &result, bool requireBgr0=false, int maxSide=1280) {
    if (result.format != MPV_FORMAT_NODE_MAP) return {};
    int64_t w=0,h=0,stride=0;
    mpv_byte_array *data=nullptr;
    const char *format=nullptr;
    const auto *fields=result.u.list;
    for (int i=0; i<fields->num; ++i) {
        const auto &v=fields->values[i];
        const auto *key=fields->keys[i];
        if (v.format==MPV_FORMAT_INT64) {
            if (!strcmp(key,"w")) w=v.u.int64;
            if (!strcmp(key,"h")) h=v.u.int64;
            if (!strcmp(key,"stride")) stride=v.u.int64;
        } else if (!strcmp(key,"data") && v.format==MPV_FORMAT_BYTE_ARRAY) data=v.u.ba;
        else if (!strcmp(key,"format") && v.format==MPV_FORMAT_STRING) format=v.u.string;
    }
    if (requireBgr0 && (!format || strcmp(format,"bgr0"))) return {};
    if (!data || !data->data || w<=0 || h<=0 || w>8192 || h>8192 || w*h>34000000 || stride<w*4 || stride>65536 ||
        data->size < static_cast<size_t>((h-1)*stride+w*4)) return {};
    auto *src=static_cast<const unsigned char *>(data->data);
    const double scale=std::min(1.0,double(maxSide)/std::max(w,h));
    const int width=std::max(1,int(std::round(w*scale)));
    const int height=std::max(1,int(std::round(h*scale)));
    Bytes out(4+width*height*4);
    out[0]=width>>8; out[1]=width&255; out[2]=height>>8; out[3]=height&255;
    for (int y=0;y<height;++y) {
        auto *row=out.data()+4+y*width*4;
        const auto *input=src+((2*y+1)*h/(2*height))*stride;
        if (width==w) std::memcpy(row,input,width*4);
        else for (int x=0;x<width;++x)
            std::memcpy(row+x*4,input+((2*x+1)*w/(2*width))*4,4);
    }
    if (requireBgr0) {
        for (size_t i=4;i<out.size();i+=4) {
            std::swap(out[i],out[i+2]);
            out[i+3]=255;
        }
    }
    return out;
}

inline Bytes readFrame(mpv_handle *player, int maxSide=1280) {
    const char *cmd[]={"screenshot-raw","video","rgba",nullptr};
    mpv_node result{};
    const int error=mpv_command_ret(player,cmd,&result);
    // libmpv 0.35 only accepts the source argument and returns BGR0.
    const bool legacy=error==MPV_ERROR_INVALID_PARAMETER;
    if (legacy) {
        const char *fallback[]={"screenshot-raw","video",nullptr};
        if (mpv_command_ret(player,fallback,&result)<0) return {};
    } else if (error<0) return {};
    auto bytes=copyFrame(result,legacy,maxSide);
    mpv_free_node_contents(&result);
    return bytes;
}
}
