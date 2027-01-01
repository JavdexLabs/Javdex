#pragma once
#include "personalCover.h"
#include <cstdlib>

namespace javdex_cover {
// Private one-source worker. Requests are serialized by the desktop. Playback
// here has no audio, subtitles, watch history or connection to the player UI.
class Picker {
    const std::string path;
    Decoder decoder{nullptr,mpv_terminate_destroy};
    bool opened=false;
    double number(const char *key) const {
        double value=0;
        return mpv_get_property(decoder.get(),key,MPV_FORMAT_DOUBLE,&value)>=0 && std::isfinite(value)
            ? value : 0;
    }
    bool flag(const char *key) const {
        int value=0;
        return mpv_get_property(decoder.get(),key,MPV_FORMAT_FLAG,&value)>=0 && value;
    }
    bool wait(bool stepping=false, double before=0) {
        auto *m=decoder.get();
        const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(12);
        while (std::chrono::steady_clock::now()<until) {
            const auto event=mpv_wait_event(m,stepping?0.01:0.2)->event_id;
            if (event==MPV_EVENT_END_FILE || event==MPV_EVENT_SHUTDOWN) return false;
            if (!stepping && event==MPV_EVENT_PLAYBACK_RESTART) return true;
            if (stepping && !flag("seeking") && flag("pause") &&
                (number("time-pos")!=before || flag("eof-reached"))) return true;
        }
        return false;
    }
public:
    explicit Picker(const std::string &file) : path(file) {}
    Bytes request(const std::string &command) {
        const bool probe=command=="resolution";
        const bool fast=command.rfind("preview ",0)==0;
        const bool preview=fast || command.rfind("precise ",0)==0;
        const bool note=command.rfind("note ",0)==0;
        if (!decoder) decoder=openDecoder(path,true,probe,preview,note);
        auto *m=decoder.get();
        if (!m) return {};
        if (!opened) {
            if (!wait() || flag("current-tracks/video/albumart") || flag("current-tracks/video/image")) return {};
            if (probe) {
                // No screenshot, seek or tone mapping. Read the source dimensions before any display scaling.
                const auto w=number("width"), h=number("height");
                if (w<1 || h<1 || w>65535 || h>65535) return {};
                const uint32_t dimensions[]={static_cast<uint32_t>(w),static_cast<uint32_t>(h)};
                Bytes data(sizeof(dimensions));
                std::memcpy(data.data(),dimensions,sizeof(dimensions));
                return data;
            }
            if (!flag("seekable") || number("duration")<=0) return {};
            char *gamma=mpv_get_property_string(m,"video-params/gamma");
            const bool hdr=gamma && (!strcmp(gamma,"pq") || !strcmp(gamma,"hlg"));
            mpv_free(gamma);
            if (hdr) return {};
            opened=true;
        }
        const double duration=number("duration");
        while (mpv_wait_event(m,0)->event_id!=MPV_EVENT_NONE) {}
        if (command!="read") {
            int paused=command!="play";
            if (mpv_set_property(m,"pause",MPV_FORMAT_FLAG,&paused)<0) return {};
        }
        if (preview || note || command.rfind("seek ",0)==0) {
            char *end=nullptr;
            const double time=std::strtod(command.c_str()+(preview?8:5),&end);
            if (!std::isfinite(time) || time<0 || !end || *end) return {};
            const auto target=std::to_string(std::min(time,std::max(0.0,duration-0.001)));
            const char *seek[]={"seek",target.c_str(),fast?"absolute+keyframes":"absolute+exact",nullptr};
            if (mpv_command(m,seek)<0 || !wait()) return {};
        } else if (command=="next" || command=="previous") {
            const double before=number("time-pos");
            const bool next=command=="next";
            if ((next && !flag("eof-reached")) || (!next && before>0.0001)) {
                const char *step[]={next?"frame-step":"frame-back-step",nullptr};
                if (mpv_command(m,step)<0 || !wait(true,before)) return {};
            }
        } else if (command!="play" && command!="pause" && command!="read") return {};
        auto frame=readFrame(m,note?1920:1280);
        if (frame.empty()) return {};
        // Private binary record, little-endian on all desktop targets.
        const double time=flag("eof-reached") ? duration : number("time-pos");
        const auto size=frame.size();
        frame.resize(size+16);
        std::memcpy(frame.data()+size,&time,8);
        std::memcpy(frame.data()+size+8,&duration,8);
        return frame;
    }
};

#ifdef JAVDEX_STANDALONE_PLAYBACK
enum class PickerMode { File, Stream, StreamProbe };
inline int runPicker(PickerMode mode=PickerMode::File) {
    const bool stream=mode!=PickerMode::File;
    const bool streamProbe=mode==PickerMode::StreamProbe;
    uint32_t size=0;
    if (std::fread(&size,4,1,stdin)!=1 || !size || size>(stream?131072u:4096u)) return 2;
    std::string file(size,'\0');
    if (std::fread(file.data(),1,size,stdin)!=size) return 2;
    if (stream ? !validStreamSource(file) : !validSource(file)) return 2;
    Picker picker(file);
    char command[64];
    while (std::fgets(command,sizeof(command),stdin)) {
        command[std::strcspn(command,"\n")]=0;
        if (streamProbe && std::strcmp(command,"resolution")) return 2;
        const auto frame=picker.request(command);
        const uint32_t length=static_cast<uint32_t>(frame.size());
        if (std::fwrite(&length,4,1,stdout)!=1 || std::fwrite(frame.data(),1,length,stdout)!=length ||
            std::fflush(stdout)!=0 || !length) return 1;
        if (streamProbe) return 0;
    }
    return 0;
}
#else
inline napi_value pick(napi_env env, napi_callback_info info) {
    size_t n=2,length=0;
    napi_value args[2],result;
    if (napi_get_cb_info(env,info,&n,args,nullptr,nullptr)!=napi_ok || n!=2 ||
        napi_get_value_string_utf8(env,args[0],nullptr,0,&length)!=napi_ok || !length || length>131072) return nullptr;
    std::string path(length,'\0');
    if (napi_get_value_string_utf8(env,args[0],path.data(),length+1,&length)!=napi_ok) return nullptr;
    char command[64];
    if (napi_get_value_string_utf8(env,args[1],command,sizeof(command),&length)!=napi_ok || length>=63) return nullptr;
    // The utility process is dedicated to this file and dies on cancel or source change.
    static Picker picker(path);
    const auto data=picker.request(command);
    if (data.empty()) napi_get_null(env,&result);
    else if (napi_create_buffer_copy(env,data.size(),data.data(),nullptr,&result)!=napi_ok) return nullptr;
    return result;
}
#endif
}
