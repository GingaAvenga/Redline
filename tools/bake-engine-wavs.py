#!/usr/bin/env python3
"""
Bake seamless multi-RPM on-load / off-load .wav loops for Redline using the
prebuilt MIT Windows Open Engine Simulator release (carlesonielfa/open-engine-sim).

Downloads the Windows release into .cache/open-engine-sim/ if missing, captures
44.1 kHz PCM directly via SDL3's disk audio driver, extracts zero-underrun
multi-cycle loops, resamples to 24 kHz mono PCM16, and writes assets/audio/.
"""

import argparse
import ctypes
import json
import math
import os
import pathlib
import re
import struct
import subprocess
import time
import urllib.request
import wave
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".cache" / "open-engine-sim"
OES_VER = "0.2.2"
OES_DIR = CACHE_DIR / f"open-engine-simulator-{OES_VER}-Windows-AMD64"
OES_ZIP = ROOT / ".cache" / f"open-engine-simulator-{OES_VER}-Windows-AMD64.zip"
OES_URL = f"https://github.com/carlesonielfa/open-engine-sim/releases/download/v{OES_VER}/open-engine-simulator-{OES_VER}-Windows-AMD64.zip"

AUDIO_OUT = ROOT / "assets" / "audio"
IN_SR = 44100
OUT_SR = 24000

# Engine families mapped to Redline tiers in js/acoustics.js.
# zoneRpms maps each recorded steady-state loop onto Redline's tier RPM band.
FAMILIES = {
    "kart": {
        "mr": "engines/atg-video-1/01_honda_trx520.mr",
        "entry": "main",
        "rpms": [2200, 3500, 4800],
        "zoneRpms": [2400, 4000, 5600],
        "tiers": ["kart"],
    },
    "i4": {
        "mr": "engines/atg-video-1/05_honda_vtec.mr",
        "entry": "main",
        "rpms": [2400, 5200, 7800],
        "ir": "ir_lib.real_engine_0",
        "mergeExhaust": True,
        "outletFlow": 2000.0,
        "equalAttenuation": True,
        "hfGain": 0.020,
        "tiers": ["f4", "nxt"],
    },
    "i6": {
        "mr": "engines/bmw/M52B28.mr",
        "entry": "M52B28",
        "rpms": [2100, 4400, 6800],
        "ir": "ir_lib.real_engine_1",
        "mergeExhaust": True,
        "outletFlow": 2000.0,
        "equalAttenuation": True,
        "hfGain": 0.018,
        "tiers": ["gt4"],
    },
    "v6": {
        "mr": "engines/atg-video-2/06_even_fire_v6.mr",
        "entry": "main",
        "rpms": [3200, 6000, 8800],
        "ir": "ir_lib.real_engine_0",
        "mergeExhaust": True,
        "outletFlow": 2400.0,
        "primaryFlow": 600.0,
        "exhaustLengths": [32],
        "equalAttenuation": True,
        "hfGain": 0.024,
        "redline": 9600,
        "revLimit": 10000,
        "intakeFlow": 900.0,
        "runnerFlow": 550.0,
        "camDuration": 248,
        "extendTiming": True,
        "simFreq": 10000,
        "tiers": ["f2", "hyper"],
    },
    "stock_v8": {
        "mr": "engines/atg-video-2/07_gm_ls.mr",
        "entry": "main",
        "rpms": [1600, 3900, 6200],
        "ir": "ir_lib.minimal_muffling_03",
        "hfGain": 0.022,
        "exhaustLengths": [46, 54],
        "tiers": ["late", "truck", "cup"],
    },
    "race_v8": {
        "mr": "engines/atg-video-2/08_ferrari_f136_v8.mr",
        "entry": "main",
        "rpms": [2000, 5200, 8400],
        "ir": "ir_lib.real_engine_0",
        "mergeExhaust": True,
        "outletFlow": 2400.0,
        "exhaustLengths": [36],
        "equalAttenuation": True,
        "hfGain": 0.022,
        "tiers": ["gt3", "lmp2"],
    },
    "gp_f1": {
        "mr": "engines/atg-video-2/12_ferrari_412_t2.mr",
        "entry": "main",
        "rpms": [4200, 8400, 12200],
        "ir": "ir_lib.minimal_muffling_01",
        "hfGain": 0.020,
        "tiers": ["gp", "indy"],
    },
}

user32 = ctypes.windll.user32
WM_ACTIVATEAPP = 0x001C
WM_ACTIVATE = 0x0006
WM_SETFOCUS = 0x0007
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_MOUSEWHEEL = 0x020A


def ensure_binary():
    exe = OES_DIR / "bin" / "engine-sim-desktop.exe"
    if exe.exists():
        return exe
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if not OES_ZIP.exists():
        print(f"Downloading {OES_URL} ...")
        urllib.request.urlretrieve(OES_URL, OES_ZIP)
    print(f"Extracting {OES_ZIP.name} ...")
    with zipfile.ZipFile(OES_ZIP, "r") as zf:
        zf.extractall(CACHE_DIR)
    if not exe.exists():
        raise RuntimeError(f"Expected binary not found after extraction: {exe}")
    return exe


def activate(hwnd):
    user32.SendMessageW(hwnd, WM_ACTIVATEAPP, 1, 0)
    user32.SendMessageW(hwnd, WM_ACTIVATE, 1, 0)
    user32.SendMessageW(hwnd, WM_SETFOCUS, 0, 0)


def key_down(hwnd, vk):
    sc = user32.MapVirtualKeyW(vk, 0)
    user32.PostMessageW(hwnd, WM_KEYDOWN, vk, 1 | (sc << 16))


def key_up(hwnd, vk):
    sc = user32.MapVirtualKeyW(vk, 0)
    user32.PostMessageW(hwnd, WM_KEYUP, vk, 1 | (sc << 16) | (1 << 30) | (1 << 31))


def tap(hwnd, vk, ms=70):
    key_down(hwnd, vk)
    time.sleep(ms / 1000.0)
    key_up(hwnd, vk)


def mouse_wheel(hwnd, delta_units):
    wp = (delta_units & 0xFFFF) << 16
    user32.PostMessageW(hwnd, WM_MOUSEWHEEL, wp, 0)


def find_hwnd_for_pid(pid, timeout=8.0):
    found = []
    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

    def cb(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            p = ctypes.c_uint()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(p))
            if p.value == pid:
                found.append(hwnd)
        return True

    proc = EnumWindowsProc(cb)
    t0 = time.time()
    while time.time() - t0 < timeout:
        found.clear()
        user32.EnumWindows(proc, 0)
        if found:
            return found[0]
        time.sleep(0.1)
    return 0


def build_temp_mr(assets_dir: pathlib.Path, spec: dict, target_rpm: int):
    rel_mr = spec["mr"]
    entry = spec["entry"]
    patched = (assets_dir / rel_mr).read_text(encoding="utf-8", errors="ignore")

    if "ir" in spec:
        patched = re.sub(r"impulse_response:\s*ir_lib\.\w+", f"impulse_response: {spec['ir']}", patched)

    if "redline" in spec:
        patched = re.sub(r"\bredline\s*:\s*[^,\r\n)]+", f"redline: {spec['redline']} * units.rpm", patched, count=1)

    if "revLimit" in spec:
        patched = re.sub(r"\brev_limit\s*:\s*[^,\r\n)]+", f"rev_limit: {spec['revLimit']} * units.rpm", patched, count=1)

    if "intakeFlow" in spec:
        patched = re.sub(r"\bintake_flow_rate\s*:\s*k_carb\([^)]+\)", f"intake_flow_rate: k_carb({spec['intakeFlow']})", patched)

    if "runnerFlow" in spec:
        patched = re.sub(r"\brunner_flow_rate\s*:\s*k_carb\([^)]+\)", f"runner_flow_rate: k_carb({spec['runnerFlow']})", patched)

    if "camDuration" in spec:
        patched = re.sub(r"duration_at_50_thou\s*:\s*\d+\s*\*\s*units\.deg", f"duration_at_50_thou: {spec['camDuration']} * units.deg", patched)

    if spec.get("extendTiming"):
        patched = patched.replace(
            ".add_sample(4000 * units.rpm, 30 * units.deg)",
            ".add_sample(4000 * units.rpm, 30 * units.deg)\n"
            "        .add_sample(6000 * units.rpm, 36 * units.deg)\n"
            "        .add_sample(9000 * units.rpm, 40 * units.deg)\n"
            "        .add_sample(11000 * units.rpm, 40 * units.deg)",
        )

    if "exhaustLengths" in spec:
        lengths = spec["exhaustLengths"]
        def _rep_exhaust(m):
            idx = int(m.group(1))
            body = m.group(2)
            if idx < len(lengths):
                body = re.sub(r"length\s*:\s*[\d.]+\s*\*\s*units\.inch", f"length: {lengths[idx]}.0 * units.inch", body)
            return f"exhaust_system exhaust{idx}({body})"
        patched = re.sub(r"exhaust_system\s+exhaust(\d+)\s*\(([^)]*)\)", _rep_exhaust, patched)

    if spec.get("equalAttenuation"):
        patched = re.sub(r"sound_attenuation\s*:\s*[^,\r\n)]+", "sound_attenuation: 1.0", patched)

    if spec.get("mergeExhaust"):
        patched = re.sub(r"exhaust_system\s*:\s*exhaust1", "exhaust_system: exhaust0", patched)
        patched = re.sub(r"\n\s*exhaust_system\s+exhaust1\s*\([^)]*\)", "", patched)

    if "outletFlow" in spec:
        patched = re.sub(r"\boutlet_flow_rate\s*:\s*k_carb\([^)]+\)", f"outlet_flow_rate: k_carb({spec['outletFlow']})", patched)

    if "primaryFlow" in spec:
        patched = re.sub(r"\bprimary_flow_rate\s*:\s*k_carb\([^)]+\)", f"primary_flow_rate: k_carb({spec['primaryFlow']})", patched)

    inject = [
        f"dyno_min_speed: {target_rpm} * units.rpm,",
        f"dyno_max_speed: {target_rpm} * units.rpm,",
    ]
    if "hfGain" in spec:
        if re.search(r"\bhf_gain\s*:", patched):
            patched = re.sub(r"\bhf_gain\s*:\s*[^,\r\n)]+", f"hf_gain: {spec['hfGain']}", patched, count=1)
        else:
            inject.append(f"hf_gain: {spec['hfGain']},")
    if "simFreq" in spec:
        if re.search(r"\bsimulation_frequency\s*:", patched):
            patched = re.sub(r"\bsimulation_frequency\s*:\s*[^,\r\n)]+", f"simulation_frequency: {spec['simFreq']}", patched, count=1)
        else:
            inject.append(f"simulation_frequency: {spec['simFreq']},")

    inject_str = "\n        ".join(inject)
    patched, n = re.subn(
        r"(engine\s+\w+\s*\()",
        rf"\1\n        {inject_str}",
        patched,
        count=1,
    )
    if n == 0:
        raise RuntimeError(f"Could not find `engine ...(` block in {rel_mr}")
    if entry != "main" and "public node main" not in patched:
        patched += (
            f"\npublic node main {{\n"
            f"    set_engine({entry}())\n"
            f"    set_vehicle(vehicle())\n"
            f"    set_transmission(transmission().add_gear(1.0))\n"
            f"}}\n"
        )
    (assets_dir / "bake_tmp.mr").write_text(patched, encoding="utf-8")
    (assets_dir / "main.mr").write_text(
        'import "engine_sim.mr"\nimport "themes/default.mr"\nimport "bake_tmp.mr"\nuse_default_theme()\nmain()\n',
        encoding="utf-8",
    )


def raw_bytes_to_frame(nbytes: int) -> int:
    return nbytes // 4  # stereo 16-bit PCM


def capture_rpm(exe: pathlib.Path, family_id: str, spec: dict, target_rpm: int):
    assets = OES_DIR / "assets"
    orig_main = (assets / "main.mr").read_text(encoding="utf-8")
    raw_file = ROOT / ".cache" / f"bake_{family_id}_{target_rpm}.raw"

    best_off = []
    best_on = []
    min_clean = int(0.35 * IN_SR)

    for attempt in range(4):
        try:
            build_temp_mr(assets, spec, target_rpm)
            if raw_file.exists():
                raw_file.unlink()

            env = dict(os.environ)
            env["SDL_AUDIO_DRIVER"] = "disk"
            env["SDL_AUDIO_DISK_OUTPUT_FILE"] = str(raw_file)
            env["SDL_AUDIO_DISK_TIMESCALE"] = "1.0"
            env["SDL_AUDIO_DEVICE_SAMPLE_FRAMES"] = "512"

            proc = subprocess.Popen(
                [str(exe)],
                cwd=str(exe.parent),
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            try:
                hwnd = find_hwnd_for_pid(proc.pid)
                if not hwnd:
                    raise RuntimeError("Simulator window did not appear")
                time.sleep(1.5)
                activate(hwnd)
                tap(hwnd, 0x09)  # Tab -> hide oscilloscopes/UI to keep CPU fast

                # Trim volume (~0.68) with Z + wheel down so int16 leveler does not clip
                key_down(hwnd, 0x5A)  # Z
                for _ in range(18):
                    mouse_wheel(hwnd, -30000)
                    time.sleep(0.03)
                key_up(hwnd, 0x5A)

                tap(hwnd, 0x41)  # A = ignition
                tap(hwnd, 0x44)  # D = dyno on
                tap(hwnd, 0x48)  # H = dyno hold on
                key_down(hwnd, 0x53)  # S = starter
                time.sleep(0.95)
                key_up(hwnd, 0x53)

                # Settle off-load at target RPM
                time.sleep(1.1)
                f_off_0 = raw_bytes_to_frame(raw_file.stat().st_size if raw_file.exists() else 0)
                time.sleep(2.4)
                f_off_1 = raw_bytes_to_frame(raw_file.stat().st_size if raw_file.exists() else 0)

                # Engage WOT for on-load capture (wait 1.3s for leveler/torque settle)
                key_down(hwnd, 0x52)  # R = full throttle
                time.sleep(1.3)
                f_on_0 = raw_bytes_to_frame(raw_file.stat().st_size if raw_file.exists() else 0)
                time.sleep(2.4)
                f_on_1 = raw_bytes_to_frame(raw_file.stat().st_size if raw_file.exists() else 0)
                key_up(hwnd, 0x52)
            finally:
                proc.terminate()
                proc.wait(timeout=5)

            raw = raw_file.read_bytes()
            s16 = struct.unpack("<" + "h" * (len(raw) // 2), raw)
            L = s16[0::2]

            off_seg = longest_clean_run(L[max(0, f_off_0) : min(len(L), f_off_1)])
            on_seg = longest_clean_run(L[max(0, f_on_0) : min(len(L), f_on_1)])
            off_rms = math.sqrt(sum(v * v for v in off_seg) / max(1, len(off_seg)))
            on_rms = math.sqrt(sum(v * v for v in on_seg) / max(1, len(on_seg)))
            if off_rms >= 3500 and len(off_seg) > len(best_off):
                best_off = off_seg
            if on_rms >= 3500 and len(on_seg) > len(best_on):
                best_on = on_seg
            if len(best_off) >= min_clean and len(best_on) >= min_clean:
                return best_off, best_on
            print(
                f"  retry {attempt + 1} for {family_id}@{target_rpm}: "
                f"off=({len(off_seg)}, best={len(best_off)}, rms={off_rms:.0f}) "
                f"on=({len(on_seg)}, best={len(best_on)}, rms={on_rms:.0f})"
            )
        finally:
            (assets / "main.mr").write_text(orig_main, encoding="utf-8")
            tmp = assets / "bake_tmp.mr"
            if tmp.exists():
                tmp.unlink()
            if raw_file.exists():
                raw_file.unlink()

    raise RuntimeError(f"Failed to capture clean audio for {family_id} @ {target_rpm} RPM")


def longest_clean_run(samples, min_zero_run=6):
    """Return the longest contiguous sub-slice free of zero-dropout runs."""
    best_a, best_b = 0, 0
    cur_a = 0
    zr = 0
    for i, x in enumerate(samples):
        if x == 0:
            zr += 1
            if zr == min_zero_run:
                end = i - min_zero_run + 1
                if end - cur_a > best_b - best_a:
                    best_a, best_b = cur_a, end
        else:
            if zr >= min_zero_run:
                cur_a = i
            zr = 0
    end = len(samples) - (zr if zr >= min_zero_run else 0)
    if end - cur_a > best_b - best_a:
        best_a, best_b = cur_a, end
    return [float(v) for v in samples[best_a:best_b]]


def lanczos3_resample(samples, in_sr: int, out_sr: int):
    """Band-limited Lanczos-3 resampling from in_sr to out_sr."""
    ratio = in_sr / out_sr
    a = 3.0
    n_in = len(samples)
    n_out = int((n_in - 2 * a * ratio) / ratio)
    out = [0.0] * max(0, n_out)
    for j in range(n_out):
        pos = (j + a) * ratio
        k0 = int(math.floor(pos))
        i_lo = max(0, k0 - 3)
        i_hi = min(n_in - 1, k0 + 4)
        acc = 0.0
        wsum = 0.0
        for i in range(i_lo, i_hi + 1):
            d = pos - i
            if abs(d) < 1e-9:
                w = 1.0
            elif abs(d) < a:
                px = math.pi * d
                w = (math.sin(px) / px) * (math.sin(px / a) / (px / a))
            else:
                continue
            acc += samples[i] * w
            wsum += w
        out[j] = acc / wsum if wsum > 1e-9 else 0.0
    return out


def spectral_summary(samples_24k):
    """512-point Hann-windowed real DFT (step=1, no aliasing)."""
    w_len = min(512, len(samples_24k))
    seg = [samples_24k[i] * 0.5 * (1.0 - math.cos(2.0 * math.pi * i / (w_len - 1))) for i in range(w_len)]
    wsum = psum = p_above300 = 0.0
    for k in range(1, w_len // 2):
        f = k * OUT_SR / w_len
        ang = 2.0 * math.pi * k / w_len
        re_v = sum(seg[i] * math.cos(ang * i) for i in range(w_len))
        im_v = sum(seg[i] * math.sin(ang * i) for i in range(w_len))
        pw = re_v * re_v + im_v * im_v
        wsum += f * pw
        psum += pw
        if f >= 300.0:
            p_above300 += pw
    tot = max(1e-9, psum)
    return round(wsum / tot, 1), round(100.0 * p_above300 / tot, 1)


def extract_seamless_loop(samples_24k, target_rpm: int):
    """Extract a phase-locked multi-cycle loop with circular seam smoothing."""
    n = len(samples_24k)
    # 4-stroke cycle period (2 crank revs) in 24kHz samples
    cyc = OUT_SR * 120.0 / target_rpm
    k = max(2, round(0.22 * OUT_SR / cyc))
    ideal_len = k * cyc
    # Keep within ~0.16..0.32s when possible
    while ideal_len < 0.16 * OUT_SR and (k + 1) * cyc < 0.34 * OUT_SR:
        k += 1
        ideal_len = k * cyc
    while ideal_len > 0.32 * OUT_SR and k > 2:
        k -= 1
        ideal_len = k * cyc

    L_nom = int(round(ideal_len))
    tol = max(10, min(40, int(round(0.05 * cyc))))
    margin = 16
    fade = min(80, max(24, L_nom // 12))

    if n < L_nom + tol + fade + 2 * margin:
        raise RuntimeError(f"Clean segment too short ({n} samples) for {target_rpm} RPM loop")

    best_score = 1e18
    best_s = margin
    best_L = L_nom
    s_lo = margin
    s_hi = n - (L_nom + tol + fade + margin)
    s_step = max(1, (s_hi - s_lo) // 80)

    for s in range(s_lo, max(s_lo + 1, s_hi), s_step):
        for L in range(L_nom - tol, L_nom + tol + 1):
            # Local waveform + derivative continuity across seam
            err = 0.0
            for j in range(-8, 9):
                d = samples_24k[s + L + j] - samples_24k[s + j]
                err += d * d
            slope_a = samples_24k[s + 1] - samples_24k[s - 1]
            slope_b = samples_24k[s + L + 1] - samples_24k[s + L - 1]
            err += 4.0 * (slope_b - slope_a) ** 2
            # Small bias for near-zero crossing start
            err += 0.25 * (samples_24k[s] ** 2)
            if err < best_score:
                best_score = err
                best_s = s
                best_L = L

    loop = samples_24k[best_s : best_s + best_L]
    tail = samples_24k[best_s + best_L : best_s + best_L + fade]
    # Short raised-cosine circular crossfade at seam
    for j in range(fade):
        w = 0.5 * (1.0 + math.cos(math.pi * j / fade))  # 1 -> 0
        loop[j] = (1.0 - w) * loop[j] + w * tail[j]

    # Remove DC offset
    mean = sum(loop) / len(loop)
    loop = [v - mean for v in loop]

    seam_jump = abs(loop[-1] - loop[0])
    rms = math.sqrt(sum(v * v for v in loop) / len(loop))
    cent_hz, above300_pct = spectral_summary(loop)
    return loop, {
        "samples": len(loop),
        "durationSec": round(len(loop) / OUT_SR, 4),
        "cycles": k,
        "seamJumpRatio": round(seam_jump / max(1.0, rms), 4),
        "rmsRaw": round(rms, 1),
        "centroidHz": cent_hz,
        "above300Pct": above300_pct,
    }


def write_wav_pcm16(path: pathlib.Path, float_samples, scale: float):
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = bytearray()
    for v in float_samples:
        iv = int(round(v * scale))
        if iv > 32767:
            iv = 32767
        elif iv < -32768:
            iv = -32768
        pcm += struct.pack("<h", iv)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(OUT_SR)
        wf.writeframes(bytes(pcm))


def bake_family(exe: pathlib.Path, family_id: str, spec: dict):
    print(f"=== Baking family '{family_id}' ({spec['mr']}) ===")
    raw_loops = {}
    metrics = {}
    zone_rpms = spec.get("zoneRpms", spec["rpms"])

    for idx, rec_rpm in enumerate(spec["rpms"]):
        z_rpm = zone_rpms[idx]
        off_44, on_44 = capture_rpm(exe, family_id, spec, rec_rpm)
        off_24 = lanczos3_resample(off_44, IN_SR, OUT_SR)
        on_24 = lanczos3_resample(on_44, IN_SR, OUT_SR)
        off_loop, off_m = extract_seamless_loop(off_24, rec_rpm)
        on_loop, on_m = extract_seamless_loop(on_24, rec_rpm)
        raw_loops[(z_rpm, "off")] = off_loop
        raw_loops[(z_rpm, "on")] = on_loop
        metrics[(z_rpm, "off")] = off_m
        metrics[(z_rpm, "on")] = on_m
        print(
            f"  rec={rec_rpm} (zone={z_rpm}) | off: {off_m['samples']} smp ({off_m['durationSec']}s, seam={off_m['seamJumpRatio']}, cent={off_m['centroidHz']}Hz >300={off_m['above300Pct']}%) "
            f"| on: {on_m['samples']} smp ({on_m['durationSec']}s, seam={on_m['seamJumpRatio']}, cent={on_m['centroidHz']}Hz >300={on_m['above300Pct']}%)"
        )

    # Equalize per-loop RMS so zone/load crossfading keeps uniform loudness,
    # while clamping peak across the whole family to <= 29000.
    for key, buf in raw_loops.items():
        rms = math.sqrt(sum(v * v for v in buf) / len(buf))
        pk = max(abs(v) for v in buf)
        g = min(9500.0 / max(1.0, rms), 29000.0 / max(1.0, pk))
        raw_loops[key] = [v * g for v in buf]

    fam_dir = AUDIO_OUT / family_id
    fam_dir.mkdir(parents=True, exist_ok=True)
    # Remove stale wavs from this family dir
    for old in fam_dir.glob("*.wav"):
        old.unlink()

    zones = []
    for z_rpm in zone_rpms:
        off_rel = f"{family_id}/{z_rpm}_off.wav"
        on_rel = f"{family_id}/{z_rpm}_on.wav"
        write_wav_pcm16(AUDIO_OUT / off_rel, raw_loops[(z_rpm, "off")], 1.0)
        write_wav_pcm16(AUDIO_OUT / on_rel, raw_loops[(z_rpm, "on")], 1.0)
        zones.append({
            "rpm": z_rpm,
            "off": off_rel,
            "on": on_rel,
            "offMeta": metrics[(z_rpm, "off")],
            "onMeta": metrics[(z_rpm, "on")],
        })
    return {
        "source": spec["mr"],
        "tiers": spec["tiers"],
        "sampleRate": OUT_SR,
        "zones": zones,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="Comma-separated family ids to bake", default="")
    args = ap.parse_args()

    exe = ensure_binary()
    selected = set(x.strip() for x in args.only.split(",") if x.strip()) if args.only else set(FAMILIES.keys())

    manifest_path = AUDIO_OUT / "manifest.json"
    manifest = {"version": 1, "sampleRate": OUT_SR, "families": {}, "tiers": {}}
    if args.only and manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    for fam_id, spec in FAMILIES.items():
        if fam_id not in selected:
            continue
        fam_entry = bake_family(exe, fam_id, spec)
        manifest["families"][fam_id] = fam_entry
        for t in spec["tiers"]:
            manifest["tiers"][t] = fam_id

    AUDIO_OUT.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {manifest_path}")


if __name__ == "__main__":
    main()
