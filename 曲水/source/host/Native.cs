using System;
using System.Drawing;
using System.Runtime.InteropServices;

/// 少数几个 .NET 没有包好的系统调用。
static class Native
{
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int attr, ref int v, int size);
    [DllImport("uxtheme.dll")] static extern int SetWindowThemeAttribute(IntPtr h, int attr, ref Wta o, int size);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int pid);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern uint GetDpiForSystem();
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint flags);

    [StructLayout(LayoutKind.Sequential)] struct Wta { public uint Flags, Mask; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L, T, R, B; }

    static void Set(IntPtr h, int attr, int v) { try { DwmSetWindowAttribute(h, attr, ref v, 4); } catch (DllNotFoundException) { } }

    /// 标题栏和界面同色，看上去是一整块。
    public static void Caption(IntPtr h, Color c, bool dark)
    {
        Set(h, 20, dark ? 1 : 0);
        Set(h, 35, c.R | c.G << 8 | c.B << 16);
        Set(h, 34, unchecked((int)0xFFFFFFFE));      // 不要边框线
    }

    /// 标题栏上不画文字和图标，任务栏里仍然有。
    public static void Bare(IntPtr h)
    {
        var o = new Wta { Flags = 3, Mask = 3 };
        try { SetWindowThemeAttribute(h, 1, ref o, 8); } catch (DllNotFoundException) { }
    }

    public static void Round(IntPtr h) { Set(h, 33, 2); }

    // ---- 主机进程跟着窗口程序一起结束，但它打开的浏览器不受牵连
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr sec, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr info, uint size);
    [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [StructLayout(LayoutKind.Sequential)]
    struct Limits
    {
        public long PerProcess, PerJob; public uint Flags; public UIntPtr Min, Max; public uint Active; public UIntPtr Affinity; public uint Priority, Schedule;
        public ulong R1, R2, R3, R4, R5, R6; public UIntPtr M1, M2, M3, M4;
    }

    public static IntPtr Job()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        var l = new Limits { Flags = 0x2000 | 0x1000 };     // 关掉就结束；孙进程不算在内
        int n = Marshal.SizeOf(typeof(Limits));
        IntPtr p = Marshal.AllocHGlobal(n);
        try { Marshal.StructureToPtr(l, p, false); SetInformationJobObject(job, 9, p, (uint)n); }
        finally { Marshal.FreeHGlobal(p); }
        return job;
    }
}
