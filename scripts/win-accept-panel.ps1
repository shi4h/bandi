# 只观察本批班底主窗及本机实测到的微信输入法候选窗类。输入只接受固定状态码，输出不带窗口信息。
param([Parameter(Mandatory=$true)][long]$OwnerWindow, [Parameter(Mandatory=$true)][uint32]$OwnerProcess)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BandiCandidate {
    const string Panel = "WeType.NativeCandidate.Direct2D.v2";
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string caption);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint process);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, uint key, out uint value, uint size);
    static IntPtr original;
    // 锁定由验收端取得的主窗和进程。只在首击之前允许窗口尚未激活，采样及选词后均要求中文键盘与前台归属。
    static bool Active(IntPtr owner, uint pid, bool initial) {
        uint actual;
        uint thread = GetWindowThreadProcessId(owner, out actual);
        if (thread == 0 || actual != pid || !IsWindowVisible(owner)) return false;
        return initial || (GetForegroundWindow() == owner && (GetKeyboardLayout(thread).ToInt64() & 65535) == 0x804);
    }
    // 只找精确候选类，不读取候选、窗口标题或按键。阴影、系统遮蔽的窗口及没有面积的窗口都不能证明候选可见。
    static IntPtr Visible(IntPtr owner) {
        IntPtr cursor = IntPtr.Zero, found = IntPtr.Zero;
        Rect window;
        if (!GetWindowRect(owner, out window)) throw new InvalidOperationException();
        // 多个候选、新增窗口不在主窗内或系统查询失败都视作不确定，不能据此判为隐藏。
        for (int i = 0; i < 32; i++) {
            cursor = FindWindowEx(IntPtr.Zero, cursor, Panel, null);
            if (cursor == IntPtr.Zero) return found;
            if (!IsWindowVisible(cursor)) continue;
            uint cloaked;
            // DWM 属性 14 标记窗口是否被桌面合成器隐藏，单看可见样式会误认后台窗口。
            if (DwmGetWindowAttribute(cursor, 14, out cloaked, 4) != 0) throw new InvalidOperationException();
            if (cloaked != 0) continue;
            Rect r;
            if (!GetWindowRect(cursor, out r)) throw new InvalidOperationException();
            // 要求有真实交集，避免另一显示器的同类候选在本窗前台时被误计。
            if (r.right <= r.left || r.bottom <= r.top || found != IntPtr.Zero ||
                r.right <= window.left || r.left >= window.right || r.bottom <= window.top || r.top >= window.bottom)
                throw new InvalidOperationException();
            found = cursor;
        }
        throw new InvalidOperationException();
    }
    // 初始与结束必须无候选，组合阶段只能是第一次见到的同一句柄。任何异常都交给父进程判未通过。
    public static bool Check(long window, uint pid, string phase) {
        var owner = new IntPtr(window);
        if (!Active(owner, pid, phase == "before")) return false;
        var found = Visible(owner);
        if (phase == "before") return original == IntPtr.Zero && found == IntPtr.Zero;
        // 选字后继续看到原面板也不能作为结束证据，必须等到候选窗口实际消失。
        if (phase == "after") return original != IntPtr.Zero && found == IntPtr.Zero;
        if (phase != "during" || found == IntPtr.Zero) return false;
        if (original == IntPtr.Zero) original = found;
        return original == found;
    }
}
'@

# 只回应当前父管道的定点读数。父进程断开时即退出，既不自行重试也不发送任何输入。
while ($null -ne ($phase = [Console]::ReadLine())) {
    if (-not [BandiCandidate]::Check($OwnerWindow, $OwnerProcess, $phase)) { [Console]::WriteLine('0'); break }
    [Console]::WriteLine('1')
}
