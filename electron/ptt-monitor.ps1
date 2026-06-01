param([int]$ParentPid = 0)

$ErrorActionPreference = 'SilentlyContinue'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), ClassInterface(ClassInterfaceType.None)]
class MMDevEnum {}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevEnum {
    int S1();
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice dev);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
    [PreserveSig] int Activate([MarshalAs(UnmanagedType.LPStruct)] Guid iid, uint ctx,
        IntPtr parms, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
}

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAEVol {
    int S1(); int S2(); int S3();  int S4();  int S5();  int S6();
    int S7(); int S8(); int S9(); int S10(); int S11();
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute,
        [MarshalAs(UnmanagedType.LPStruct)] Guid ctx);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

public class MicPTT {
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int v);
    static IAEVol _vol;
    static Guid   _g = Guid.Empty;
    static string _status = "UNINIT";

    static MicPTT() {
        _status = "START;";
        try {
            var e = (IMMDevEnum)Activator.CreateInstance(typeof(MMDevEnum));
            _status += "ENUM_OK;";
            IMMDevice d = null;
            int hr = e.GetDefaultAudioEndpoint(1, 1, out d);
            _status += "COMM_hr(0x" + hr.ToString("X") + ");";
            if (hr != 0 || d == null) {
                hr = e.GetDefaultAudioEndpoint(1, 0, out d);
                _status += "CONS_hr(0x" + hr.ToString("X") + ");";
            }
            if (d == null) { _status += "NO_DEV;"; return; }
            object v;
            hr = d.Activate(new Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), 23, IntPtr.Zero, out v);
            _status += "ACT_hr(0x" + hr.ToString("X") + ");";
            if (hr != 0 || v == null) { _status += "ACT_FAIL;"; return; }
            _vol = (IAEVol)v;
            _status += "VOL_OK";
        } catch (Exception ex) {
            _status += "EX:" + ex.GetType().Name + ":" + ex.Message;
        }
    }

    public static string Status()   { return _status; }
    public static bool   HasAudio() { return _vol != null; }
    public static void   Mute(bool m) {
        try { if (_vol != null) _vol.SetMute(m, _g); } catch {}
    }
}
"@ -Language CSharp

$vk   = __VK__
$was  = $false
$hasA = [MicPTT]::HasAudio()
$stat = [MicPTT]::Status()

[Console]::Out.WriteLine("COREAUDIO:" + $(if ($hasA) {"OK"} else {"FAIL"}) + ":DETAIL:" + $stat)
[Console]::Out.Flush()

if ($hasA) {
    [MicPTT]::Mute($true)
    [Console]::Out.WriteLine("MIC:MUTED:startup")
} else {
    [Console]::Out.WriteLine("MIC:CTRL:unavailable")
}
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()

# Main loop — runs forever until the parent Electron process exits.
# No Console.In.Peek() — that blocks indefinitely on an open pipe.
# Instead we check the parent PID every ~1 s (125 × 8 ms iterations).
$tick = 0
while ($true) {
    $down = ([MicPTT]::GetAsyncKeyState($vk) -band 0x8000) -ne 0

    if ($down -ne $was) {
        if ($hasA) {
            [MicPTT]::Mute(-not $down)
            if ($down) { [Console]::Out.WriteLine("MIC:UNMUTED") }
            else       { [Console]::Out.WriteLine("MIC:MUTED")   }
            [Console]::Out.Flush()
        }
        if ($down) { [Console]::Out.WriteLine("d"); [Console]::Out.Flush() }
        else       { [Console]::Out.WriteLine("u"); [Console]::Out.Flush() }
        $was = $down
    }

    $tick++
    if ($tick -ge 125 -and $ParentPid -gt 0) {
        $tick = 0
        $alive = $null -ne (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)
        if (-not $alive) {
            if ($hasA) { [MicPTT]::Mute($false) }
            [Console]::Out.WriteLine("EXIT:parent_gone")
            [Console]::Out.Flush()
            break
        }
    }

    Start-Sleep -Milliseconds 8
}
