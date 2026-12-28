// 加载 Android arm64 的 libns.so（bionic 编译），在 glibc 下用假 JNIEnv 调用其 JNI 函数。
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <stdint.h>
#include <dlfcn.h>
#include "jni.h"
#include <signal.h>
#include <execinfo.h>
#include <ucontext.h>

static void segv_handler(int sig, siginfo_t *si, void *uc) {
    ucontext_t *u = (ucontext_t *)uc;
    unsigned long pc = (unsigned long)u->uc_mcontext.pc;
    fprintf(stderr, "\n[SEGV] sig=%d addr=%p pc=%p lr=%p sp=%p\n",
            sig, si->si_addr, (void *)pc,
            (void *)u->uc_mcontext.regs[30], (void *)u->uc_mcontext.sp);
    void *bt[32];
    int n = backtrace(bt, 32);
    backtrace_symbols_fd(bt, n, 2);
    _exit(139);
}

// ---------- bionic 兼容垫片 ----------
char __sF[8192];                              // bionic 的 stdin/stdout/stderr 数组占位
int  __android_log_print(int prio, const char *tag, const char *fmt, ...) { return 0; }
void android_set_abort_message(const char *msg) { fprintf(stderr, "[abort] %s\n", msg); }

// ---------- 假 jstring ----------
typedef struct { char *s; } FStr;
#define F(j) ((FStr *)(j))

static jint  f_GetVersion(JNIEnv *e) { (void)e; return JNI_VERSION_1_6; }
static jint  f_GetStringUTFLength(JNIEnv *e, jstring s) { (void)e; return s ? (jint)strlen(F(s)->s) : 0; }
static jint  f_GetStringLength(JNIEnv *e, jstring s) { return f_GetStringUTFLength(e, s); }
static const char *f_GetStringUTFChars(JNIEnv *e, jstring s, jboolean *isCopy) {
    (void)e;
    if (!s) return NULL;
    if (isCopy) *isCopy = JNI_TRUE;
    return strdup(F(s)->s);
}
static void f_ReleaseStringUTFChars(JNIEnv *e, jstring s, const char *chars) {
    /* 该 so 的代码在 Release 之后还继续使用这个指针（ART 下侥幸可用），
       所以这里故意不 free，避免被后续 malloc 复用而写坏数据。 */
    (void)e; (void)s; (void)chars;
}
static jobject f_NewGlobalRef(JNIEnv *e, jobject o) { (void)e; return o; }
static void f_DeleteGlobalRef(JNIEnv *e, jobject o) { (void)e; (void)o; }
static jobject f_NewLocalRef(JNIEnv *e, jobject o) { (void)e; return o; }
static void f_DeleteLocalRef(JNIEnv *e, jobject o) { (void)e; (void)o; }
static jboolean f_IsSameObject(JNIEnv *e, jobject a, jobject b) { (void)e; return a == b; }
static jint f_EnsureLocalCapacity(JNIEnv *e, jint n) { (void)e; (void)n; return 0; }
static void f_GetStringUTFRegion(JNIEnv *e, jstring s, jsize start, jsize len, char *buf) {
    (void)e; if (s) memcpy(buf, F(s)->s + start, len);
}
static jstring f_NewStringUTF(JNIEnv *e, const char *utf) {
    (void)e;
    FStr *f = (FStr *)calloc(1, sizeof(FStr));
    f->s = strdup(utf ? utf : "");
    return (jstring)f;
}
static jsize f_GetArrayLength(JNIEnv *e, jarray a) { (void)e; (void)a; return 0; }

static void jni_unimpl(void) {
    fprintf(stderr, "[JNI UNIMPL] called from %p\n", __builtin_return_address(0));
    _exit(3);
}
static struct JNINativeInterface_ tbl;
static void init_tbl(void) {
    void **p = (void **)&tbl;
    size_t n = sizeof(tbl) / sizeof(void *);
    for (size_t i = 0; i < n; i++) p[i] = (void *)jni_unimpl;
    tbl.GetVersion = f_GetVersion;
    tbl.GetStringUTFLength = f_GetStringUTFLength;
    tbl.GetStringLength = f_GetStringLength;
    tbl.GetStringUTFChars = f_GetStringUTFChars;
    tbl.ReleaseStringUTFChars = f_ReleaseStringUTFChars;
    tbl.GetStringUTFRegion = f_GetStringUTFRegion;
    tbl.NewStringUTF = f_NewStringUTF;
    tbl.GetArrayLength = f_GetArrayLength;
    tbl.NewGlobalRef = f_NewGlobalRef;
    tbl.DeleteGlobalRef = f_DeleteGlobalRef;
    tbl.NewLocalRef = f_NewLocalRef;
    tbl.DeleteLocalRef = f_DeleteLocalRef;
    tbl.IsSameObject = f_IsSameObject;
    tbl.EnsureLocalCapacity = f_EnsureLocalCapacity;
}

// C++ 风格 JNIEnv：env 指向的结构首字段是函数表指针
struct FakeEnv { const struct JNINativeInterface_ *functions; };
static struct FakeEnv g_env = { NULL };

// ---------- 调用 ----------
int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "usage: %s <libns.so path> <func> [args...]\n", argv[0]);
        return 2;
    }
    init_tbl();
    g_env.functions = &tbl;
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_sigaction = segv_handler;
    sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
    sigaction(SIGSEGV, &sa, NULL);
    sigaction(SIGBUS, &sa, NULL);
    sigaction(SIGABRT, &sa, NULL);

    void *h = dlopen(argv[1], RTLD_NOW | RTLD_GLOBAL);
    if (!h) { fprintf(stderr, "dlopen failed: %s\n", dlerror()); return 1; }

    JNIEnv *env = (JNIEnv *)&g_env;
    const char *fn = argv[2];

    if (strcmp(fn, "ptrs") == 0) {
        /* 找到 libns 基址 */
        typedef struct { const char *name; void *base; } M;
        static M m; 
        int cb(void *info, size_t sz, void *data) { (void)sz;(void)data; return 0; }
        (void)cb;
        void *sym = dlsym(h, "Java_com_bcoin_ns_S_s");
        Dl_info di;
        if (dladdr(sym, &di)) {
            unsigned long base = (unsigned long)di.dli_fbase;
            fprintf(stderr, "base=%p\n", (void*)base);
            unsigned long addrs[] = {0x49f40, 0x49f20, 0x49f70, 0x49f98, 0x49f00, 0x49f80};
            for (int i = 0; i < 6; i++) {
                void **slot = (void**)(base + addrs[i]);
                fprintf(stderr, "  [%#lx] = %p\n", addrs[i], *slot);
            }
        } else fprintf(stderr, "dladdr failed\n");
        return 0;
    }

    // 便捷模式：probe <token> <input> —— 打印内在状态
    if (strcmp(fn, "probe") == 0 && argc > 4) {
        jstring (*ft)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_ft");
        jstring (*ss)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_s");
        void **pk = dlsym(h, "k"), **piv = dlsym(h, "iv"), **ptk = dlsym(h, "tk");
        int *pidx = dlsym(h, "idxMethod");
        char *ptok = dlsym(h, "token"), *psign = dlsym(h, "__sign__");
        void dump(const char *tag) {
            fprintf(stderr, "[%s] idxMethod=%d\n", tag, pidx ? *pidx : -999);
            if (pk) { fprintf(stderr, "   k  : "); for (int i = 0; i < 16; i++) fprintf(stderr, "%02x", ((unsigned char*)pk)[i]); fprintf(stderr, "  |%s|\n", (char*)pk); }
            if (piv) { fprintf(stderr, "   iv : "); for (int i = 0; i < 16; i++) fprintf(stderr, "%02x", ((unsigned char*)piv)[i]); fprintf(stderr, "  |%s|\n", (char*)piv); }
            if (ptk) { fprintf(stderr, "   tk : "); for (int i = 0; i < 16; i++) fprintf(stderr, "%02x", ((unsigned char*)ptk)[i]); fprintf(stderr, "\n"); }
            if (ptok) { fprintf(stderr, "   token(raw): %s\n", ptok); }
            if (psign) { fprintf(stderr, "   sign(raw): %s\n", psign); }
        }
        dump("init");
        ft(env, NULL, f_NewStringUTF(env, argv[3]));
        dump("after ft");
        for (int i = 0; i < 3; i++) {
            jstring r = ss(env, NULL, f_NewStringUTF(env, argv[4]));
            printf("%s\n", r ? F(r)->s : "(null)");
            dump("after s");
        }
        return 0;
    }

    // 便捷模式：sign3 <token> <input> == ft(token) 后连续调用 3 次 s()
    if (strcmp(fn, "sign3") == 0 && argc > 4) {
        jstring (*ft)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_ft");
        jstring (*ss)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_s");
        ft(env, NULL, f_NewStringUTF(env, argv[3]));
        for (int k = 0; k < 8; k++) {
            jstring r = ss(env, NULL, f_NewStringUTF(env, argv[4]));
            printf("%s\n", r ? F(r)->s : "(null)");
        }
        return 0;
    }

    // 便捷模式：dec <token> <cipher> == ft(token) 然后 d(cipher)
    if (strcmp(fn, "dec") == 0 && argc > 4) {
        jstring (*ft)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_ft");
        jstring (*dd)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_d");
        if (!ft || !dd) { fprintf(stderr, "missing ft/d\n"); return 1; }
        ft(env, NULL, f_NewStringUTF(env, argv[3]));
        jstring r = dd(env, NULL, f_NewStringUTF(env, argv[4]));
        printf("%s\n", r ? F(r)->s : "(null)");
        return 0;
    }

    // 便捷模式：sign <token> <input>  ==  ft(token) 然后 s(input)
    if (strcmp(fn, "sign") == 0 && argc > 4) {
        jstring (*ft)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_ft");
        jstring (*ss)(JNIEnv *, jclass, jstring) =
            (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, "Java_com_bcoin_ns_S_s");
        if (!ft || !ss) { fprintf(stderr, "missing ft/s\n"); return 1; }
        jstring t = f_NewStringUTF(env, argv[3]);
        jstring tr = ft(env, NULL, t);
        if (tr) fprintf(stderr, "[ft] %s\n", F(tr)->s);
        jstring in = f_NewStringUTF(env, argv[4]);
        jstring r = ss(env, NULL, in);
        printf("%s\n", r ? F(r)->s : "(null)");
        return 0;
    }

    // 统一签名：jstring f(JNIEnv*, jclass, jstring) —— s/d/ft/gt
    jstring (*f1)(JNIEnv *, jclass, jstring) = (jstring(*)(JNIEnv *, jclass, jstring))dlsym(h, fn);
    // q/concatTokenMd5: jstring f(JNIEnv*, jclass, jstring, jstring)
    jstring (*f2)(JNIEnv *, jclass, jstring, jstring) =
        (jstring(*)(JNIEnv *, jclass, jstring, jstring))dlsym(h, fn);

    if (f2 && (strstr(fn, "_q") || strstr(fn, "concatTokenMd5"))) {
        jstring a = NULL, b = NULL;
        if (argc > 3) a = f_NewStringUTF(env, argv[3]);
        if (argc > 4) b = f_NewStringUTF(env, argv[4]);
        jstring r = f2(env, NULL, a, b);
        printf("%s\n", r ? F(r)->s : "(null)");
        return 0;
    }
    if (!f1) { fprintf(stderr, "dlsym failed for %s: %s\n", fn, dlerror()); return 1; }
    jstring in = NULL;
    if (argc > 3) in = f_NewStringUTF(env, argv[3]);
    jstring r = f1(env, NULL, in);
    printf("%s\n", r ? F(r)->s : "(null)");
    return 0;
}
