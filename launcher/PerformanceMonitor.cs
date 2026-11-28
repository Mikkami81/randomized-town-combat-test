using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;

internal sealed class PerformanceMonitor : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Memory
    {
        public uint Length, Load;
        public ulong Total, Available, TotalPage, AvailablePage, TotalVirtual, AvailableVirtual, Extended;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CounterItem
    {
        public IntPtr Name;
        public uint Status;
        public double Value;
    }

    [DllImport("kernel32.dll")]
    private static extern bool GetSystemTimes(out ulong idle, out ulong kernel, out ulong user);
    [DllImport("kernel32.dll")]
    private static extern bool GlobalMemoryStatusEx(ref Memory status);
    [DllImport("pdh.dll", EntryPoint = "PdhOpenQueryW")]
    private static extern uint OpenQuery(IntPtr source, IntPtr user, out IntPtr query);
    [DllImport("pdh.dll", EntryPoint = "PdhAddEnglishCounterW", CharSet = CharSet.Unicode)]
    private static extern uint AddCounter(IntPtr query, string path, IntPtr user, out IntPtr counter);
    [DllImport("pdh.dll", EntryPoint = "PdhCollectQueryData")]
    private static extern uint Collect(IntPtr query);
    [DllImport("pdh.dll", EntryPoint = "PdhGetFormattedCounterArrayW")]
    private static extern uint CounterArray(IntPtr counter, uint format, ref uint size, ref uint count, IntPtr items);
    [DllImport("pdh.dll", EntryPoint = "PdhCloseQuery")]
    private static extern uint CloseQuery(IntPtr query);

    private readonly IntPtr query, gpu, vram;
    private ulong previousIdle, previousTotal;

    public PerformanceMonitor()
    {
        if (OpenQuery(IntPtr.Zero, IntPtr.Zero, out query) == 0)
        {
            AddCounter(query, @"\GPU Engine(*)\Utilization Percentage", IntPtr.Zero, out gpu);
            AddCounter(query, @"\GPU Adapter Memory(*)\Dedicated Usage", IntPtr.Zero, out vram);
        }
    }

    private static bool Read(IntPtr counter, Action<string, double> accept)
    {
        if (counter == IntPtr.Zero) return false;
        uint size = 0, count = 0;
        CounterArray(counter, 0x200, ref size, ref count, IntPtr.Zero);
        if (size == 0) return false;
        var buffer = Marshal.AllocHGlobal((int)size);
        try
        {
            if (CounterArray(counter, 0x200, ref size, ref count, buffer) != 0) return false;
            bool found = false;
            var stride = Marshal.SizeOf(typeof(CounterItem));
            for (int i = 0; i < count; i++)
            {
                var item = (CounterItem)Marshal.PtrToStructure(IntPtr.Add(buffer, i * stride), typeof(CounterItem));
                if (item.Status > 1 || double.IsNaN(item.Value) || double.IsInfinity(item.Value)) continue;
                accept(Marshal.PtrToStringUni(item.Name) ?? "", Math.Max(0, item.Value));
                found = true;
            }
            return found;
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    public string Sample()
    {
        var memory = new Memory { Length = (uint)Marshal.SizeOf(typeof(Memory)) };
        bool hasMemory = GlobalMemoryStatusEx(ref memory);
        double? cpu = null, gpuLoad = null, dedicated = null;
        ulong idle, kernel, user;
        if (GetSystemTimes(out idle, out kernel, out user))
        {
            var total = kernel + user;
            if (previousTotal > 0 && total > previousTotal && idle >= previousIdle)
                cpu = Math.Max(0, Math.Min(100, 100 * (1 - (idle - previousIdle) / (double)(total - previousTotal))));
            previousTotal = total;
            previousIdle = idle;
        }
        if (query != IntPtr.Zero && Collect(query) == 0)
        {
            var engines = new Dictionary<string, double>();
            if (Read(gpu, (name, load) =>
            {
                var start = name.IndexOf("luid_", StringComparison.OrdinalIgnoreCase);
                var key = start >= 0 ? name.Substring(start) : name;
                double value;
                engines.TryGetValue(key, out value);
                engines[key] = value + load;
            }))
            {
                double peak = 0;
                foreach (var load in engines.Values) peak = Math.Max(peak, load);
                gpuLoad = Math.Min(100, peak);
            }
            double bytes = 0;
            if (Read(vram, (_, used) => { bytes += used; })) dedicated = bytes;
        }
        return "{\"performance\":{\"cpu\":" + Number(cpu) + ",\"gpu\":" + Number(gpuLoad)
            + ",\"memoryUsed\":" + Number(hasMemory ? (double?)(memory.Total - memory.Available) : null)
            + ",\"memoryTotal\":" + Number(hasMemory ? (double?)memory.Total : null)
            + ",\"vramUsed\":" + Number(dedicated) + "}}";
    }

    private static string Number(double? value)
    {
        return value.HasValue ? value.Value.ToString("0.##", CultureInfo.InvariantCulture) : "null";
    }

    public void Dispose() { if (query != IntPtr.Zero) CloseQuery(query); }
}
