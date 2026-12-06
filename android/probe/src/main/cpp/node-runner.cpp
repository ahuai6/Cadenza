// Starts Node once in this process (it cannot be started twice) with the given arguments, on the calling thread, and
// returns its exit code. Node's stdout and stderr go to logcat under the tag CadenzaNode.
#include <android/log.h>
#include <jni.h>
#include <pthread.h>
#include <unistd.h>

#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "node.h"

namespace {

const char* const kTag = "CadenzaNode";

// Node's stdout and stderr, read line by line from a pipe into logcat.
int pipeFds[2];
void* pumpOutput(void*) {
    char buf[1024];
    std::string line;
    ssize_t n;
    while ((n = read(pipeFds[0], buf, sizeof buf)) > 0) {
        for (ssize_t i = 0; i < n; i++) {
            if (buf[i] == '\n') {
                __android_log_write(ANDROID_LOG_INFO, kTag, line.c_str());
                line.clear();
            } else {
                line.push_back(buf[i]);
            }
        }
    }
    return nullptr;
}
void redirectOutput() {
    setvbuf(stdout, nullptr, _IOLBF, 0);
    setvbuf(stderr, nullptr, _IONBF, 0);
    if (pipe(pipeFds) != 0) return;
    dup2(pipeFds[1], STDOUT_FILENO);
    dup2(pipeFds[1], STDERR_FILENO);
    pthread_t t;
    if (pthread_create(&t, nullptr, pumpOutput, nullptr) == 0) pthread_detach(t);
}

}  // namespace

extern "C" JNIEXPORT jint JNICALL Java_app_cadenza_probe_NodeRunner_start(JNIEnv* env, jclass, jobjectArray args) {
    redirectOutput();
    const jsize argc = env->GetArrayLength(args);
    std::vector<std::string> strings;
    size_t total = 0;
    for (jsize i = 0; i < argc; i++) {
        auto s = static_cast<jstring>(env->GetObjectArrayElement(args, i));
        const char* c = env->GetStringUTFChars(s, nullptr);
        strings.emplace_back(c);
        env->ReleaseStringUTFChars(s, c);
        env->DeleteLocalRef(s);
        total += strings.back().size() + 1;
    }
    // (Node expects its arguments in one contiguous block, as the operating system lays them out)
    char* block = static_cast<char*>(calloc(total, 1));
    std::vector<char*> argv;
    char* at = block;
    for (const auto& s : strings) {
        memcpy(at, s.c_str(), s.size());
        argv.push_back(at);
        at += s.size() + 1;
    }
    argv.push_back(nullptr);
    const int code = node::Start(argc, argv.data());
    free(block);
    return code;
}
