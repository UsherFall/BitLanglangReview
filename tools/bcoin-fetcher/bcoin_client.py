#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""币coin（com.temperaturecoin）实盘数据客户端。

底层：
  host   : https://i.bicoin.com.cn
  鉴权   : 登录接口 /user/login 返回的 token，放在 HTTP header `token` 和 query 参数 `token`
  签名   : sign = native_lib.s( time + salt + endpoint )
           endpoint = 接口路径最后一段，time = 毫秒时间戳，salt = 0-9 的随机整数
           签名由 App 自己的原生库 libns.so 计算（本包用 shim 直接调用该 .so）
  加密   : 部分接口（*Encryption / *BySecretNew）的 data 是加密串，需 libns.so 的 d() 解密

本模块所有函数都依赖包内 bin/ 下的 shim 与 libns_patched.so（arm64 Linux 可执行）。
"""
import json
import os
import random
import ssl
import subprocess
import time
import urllib.parse
import urllib.request
import urllib.error
import hashlib

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = "https://i.bicoin.com.cn"
SESSION_FILE = os.path.join(HERE, "session.json")


def _resolve_bin_dir():
    """sdcard 之类的挂载是 noexec，dlopen/执行会失败；遇到这种情况把 bin/ 复制到可执行目录。"""
    src = os.path.join(HERE, "bin")
    try:
        ok = os.access(os.path.join(src, "shim"), os.X_OK)
        if ok and not HERE.startswith(("/sdcard", "/mnt", "/storage")):
            return src
    except OSError:
        pass
    import shutil, tempfile
    dst = os.path.join(tempfile.gettempdir(), "bcoin-fetcher-bin")
    if not os.path.exists(os.path.join(dst, "shim")):
        shutil.rmtree(dst, ignore_errors=True)
        shutil.copytree(src, dst)
    try:
        os.chmod(os.path.join(dst, "shim"), 0o755)
        for n in os.listdir(os.path.join(dst, "libs")):
            os.chmod(os.path.join(dst, "libs", n), 0o755)
    except OSError:
        pass
    return dst


BIN_DIR = _resolve_bin_dir()
SHIM = os.path.join(BIN_DIR, "shim")
LIBSO = os.path.join(BIN_DIR, "libns_patched.so")
_ENV = {**os.environ, "LD_LIBRARY_PATH": os.path.join(BIN_DIR, "libs")}
_CTX = ssl.create_default_context()
_CTX.check_hostname = False
_CTX.verify_mode = ssl.CERT_NONE


# ---------------------------------------------------------------- session
def load_session():
    with open(SESSION_FILE) as f:
        return json.load(f)


def save_session(token, uid=None, phone=None, area_code="86"):
    sess = {"token": token, "uid": uid, "phone": phone, "areaCode": area_code,
            "at": time.strftime("%Y-%m-%d %H:%M:%S")}
    with open(SESSION_FILE, "w") as f:
        json.dump(sess, f, ensure_ascii=False, indent=1)
    try:
        os.chmod(SESSION_FILE, 0o600)
    except OSError:
        pass
    return sess


def _token():
    return load_session()["token"]


def login(phone, password, area_code="86", save=True):
    """明文密码登录（不需要签名）。成功后保存 token 到 session.json。

    注意：走接口登录可能让 App 端当前会话掉线，需要重新在 App 里登录。
    """
    body = {"phone": phone, "password": password, "areaCode": area_code}
    res = _http("user/login", body, method="POST", token=None, signed=False)
    if res.get("code") != 0:
        raise RuntimeError(f"login failed: {res.get('code')} {(res.get('dialog') or {}).get('title')}")
    d = res["data"]
    token = d["token"]
    uid = (d.get("userData") or {}).get("id")
    if save:
        save_session(token, uid=uid, phone=phone, area_code=area_code)
    return {"token": token, "uid": uid}


# ---------------------------------------------------------------- native shim
def _shim(mode, *args):
    """调用 shim：mode = sign | dec，参数按需传入。"""
    cmd = [SHIM, LIBSO, mode, _token(), *args]
    r = subprocess.run(cmd, capture_output=True, text=True, env=_ENV, timeout=60)
    if not r.stdout.strip():
        raise RuntimeError(f"shim {mode} failed: {r.stderr[:300]}")
    return r.stdout.strip()


def sign(text):
    """计算接口签名：sign = s(time + salt + endpoint)。"""
    return _shim("sign", text)


def decrypt(blob):
    """解密 *Encryption / *BySecretNew 接口的 data 字段（base64 串）。"""
    return _shim("dec", blob)


# ---------------------------------------------------------------- http
def _http(path, params=None, method="GET", token="__default__", signed=True):
    """底层请求。token=None 表示不带 token（登录接口用）。"""
    if token == "__default__":
        token = _token()
    name = path.rstrip("/").split("/")[-1]
    p = dict(params or {})
    h = {"User-Agent": "okhttp/3.12.0", "versionNum": "541", "Accept": "application/json"}
    if token:
        h["token"] = token
        p.setdefault("token", token)
    if signed:
        t = str(int(time.time() * 1000))
        salt = str(random.randint(0, 9))
        sg = sign(t + salt + name)
        p.update({"time": t, "salt": salt, "sign": sg})
        h.update({"time": t, "salt": salt, "sign": sg})
    p.setdefault("versionNum", "541")
    url = BASE + "/" + path.lstrip("/")
    data = None
    if method == "GET":
        url += "?" + urllib.parse.urlencode(p)
    else:
        h["Content-Type"] = "application/json; charset=utf-8"
        data = json.dumps(p, ensure_ascii=False).encode()
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30, context=_CTX) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as e:
        return {"_http": e.code, "_body": e.read(300).decode("utf-8", "replace")}
    except Exception as e:
        return {"_err": f"{type(e).__name__}: {e}"}
    try:
        return json.loads(raw.decode("utf-8", "replace"))
    except Exception:
        return {"_raw": raw[:500].decode("utf-8", "replace")}


def call(path, params=None, method="GET"):
    """带登录态 + 签名的请求，自动解密 data。"""
    res = _http(path, params, method=method)
    d = res.get("data")
    if isinstance(d, str) and d and not d.startswith("{") and not d.startswith("["):
        try:
            res["data"] = json.loads(decrypt(d))
            res["_decrypted"] = True
        except Exception:
            res["_raw_data"] = d
    return res


# ---------------------------------------------------------------- 业务接口
def subscriptions():
    """我订阅的实盘账户列表 + 近期操作动态。

    返回 data = {bigVList: [...], operationList: {operationDatas: [...]}, ...}
    """
    bigv, ops = [], []
    for page in range(1, 50):
        r = call("lrBigVIndex/firmOffer/getUserFollowPageDateEncryption",
                 {"pageNum": str(page), "pageSize": "30"})
        if r.get("code") != 0:
            break
        d = r.get("data") or {}
        lst = d.get("bigVList") or []
        ol = (d.get("operationList") or {}).get("operationDatas") or []
        if not lst and not ol:
            break
        bigv += lst
        ops += ol
        if len(lst) < 30:
            break
    seen, uniq = set(), []
    for x in bigv:
        k = x.get("leaderId")
        if k and k not in seen:
            seen.add(k)
            uniq.append(x)
    return {"bigVList": uniq, "operationFeed": ops}


def account(user_id, exchange=""):
    """某个实盘账户的概况。

    返回 data 含：balance 账户资产、profit 累计收益、winningRate 胜率、
    monthIncome、allIncome、ratioMap、futurePosition（持仓数组）、stock 等。
    """
    return call("lrBigVIndex/firmOffer/getUserAccountInfoBySecretNew",
                {"userId": str(user_id), "exchange": exchange})


def operations(leader_id, exchange, max_pages=100):
    """操作流水（按时间倒序）。offset 从 1 开始，每页 20 条。"""
    out = []
    for page in range(1, max_pages + 1):
        r = call("lrBigVEntrust/entrust/getEntrustByUserIdBySecretNew",
                 {"leaderId": str(leader_id), "offset": str(page),
                  "sort": "desc", "exchange": exchange})
        if r.get("code") != 0:
            out.append({"_err": r})
            break
        d = r.get("data") or {}
        lst = d.get("entrustHistList") or []
        if not lst:
            break
        out += lst
        total_pages = d.get("page") or 0
        if total_pages and page >= total_pages:
            break
        if len(lst) < 20:
            break
    return out


def history_positions(param_a="", page_num=1, page_size=10):
    """历史持仓/历史委托（对应 App 的“历史持仓”）。返回结构未完全验证。"""
    return call("lrBigVEntrust/entrust/getOrdersByParamABySecretNew",
                {"paramA": str(param_a), "pageNum": str(page_num), "pageSize": str(page_size)})


def leader_info(leader_id):
    """高手主页信息（非签名接口，metadata 为主）。"""
    return call("settingFirmOffer/showLeaderInfoById", {"leaderId": str(leader_id)})
