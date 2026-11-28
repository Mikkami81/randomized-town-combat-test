using System;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class GameWindow : Form
{
    private const string GameHost = "cover-lab.example";
    private const string GameUrl = "https://" + GameHost + "/index.html";
    private const string MatchOrigin = "https://cover-lab-playtest.earnedgeode1.chatgpt.site";
    private static readonly HttpClient MatchClient = new HttpClient(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false
    }) { Timeout = TimeSpan.FromSeconds(8) };
    private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
    private Rectangle windowedBounds;
    private bool fullscreen;
    private PerformanceMonitor performanceMonitor;
    private bool performanceBusy;
    private const int WmDpiChanged = 0x02E0;

    [DllImport("user32.dll")]
    private static extern uint GetDpiForWindow(IntPtr window);

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new GameWindow());
    }

    private GameWindow()
    {
#if GRAPHICS_PREVIEW
        Text = "掩体实验场 · 项目预览";
#else
        Text = "掩体实验场";
#endif
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1100, 700);
        Controls.Add(view);
        Shown += InitializeGame;
    }

    private static string ResolveGameFiles(string launcherDirectory)
    {
#if GRAPHICS_PREVIEW
        var projectRoot = Path.GetFullPath(Path.Combine(launcherDirectory, "..", ".."));
        var gameFiles = Path.Combine(projectRoot, "dist");
        if (!File.Exists(Path.Combine(projectRoot, "package.json"))
            || !File.Exists(Path.Combine(gameFiles, "index.html")))
            throw new FileNotFoundException("找不到项目的构建产物。请保留预览启动器在 release 下，并在项目根目录运行 pnpm build。");
#else
        var gameFiles = Path.Combine(launcherDirectory, "dist");
        if (!File.Exists(Path.Combine(gameFiles, "index.html")))
            throw new FileNotFoundException("找不到游戏文件。请将整个游戏文件夹一起解压或移动。");
#endif
        return gameFiles;
    }

    private async void InitializeGame(object sender, EventArgs args)
    {
        try
        {
            var gameFiles = ResolveGameFiles(AppDomain.CurrentDomain.BaseDirectory);

            var userData = Path.Combine(Environment.GetFolderPath(
                Environment.SpecialFolder.LocalApplicationData), "CoverLab", "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(null, userData);
            if (IsDisposed) return;
            await view.EnsureCoreWebView2Async(environment);
            if (IsDisposed) return;

            var core = view.CoreWebView2;
            core.SetVirtualHostNameToFolderMapping(GameHost, gameFiles,
                CoreWebView2HostResourceAccessKind.DenyCors);
            core.AddWebResourceRequestedFilter("https://" + GameHost + "/api/match", CoreWebView2WebResourceContext.All);
            core.AddWebResourceRequestedFilter("https://" + GameHost + "/cdn-cgi/trace", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += ForwardMatchRequest;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.NavigationStarting += (_, navigation) => navigation.Cancel = !IsGameUrl(navigation.Uri);
            core.NewWindowRequested += (_, request) => request.Handled = true;
            core.DownloadStarting += (_, download) =>
            {
                var name = Path.GetFileName(download.ResultFilePath);
                if (!name.StartsWith("render-log-", StringComparison.Ordinal)
                    || !name.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) return;
                download.Handled = true;
                using (var save = new SaveFileDialog
                {
                    Title = "保存渲染诊断日志", Filter = "JSON 日志 (*.json)|*.json",
                    FileName = name, DefaultExt = "json", AddExtension = true
                })
                {
                    if (save.ShowDialog(this) == DialogResult.OK) download.ResultFilePath = save.FileName;
                    else download.Cancel = true;
                }
            };
            core.WebMessageReceived += (_, message) =>
            {
                if (!IsGameUrl(message.Source)) return;
                if (message.WebMessageAsJson == "\"toggle-fullscreen\"")
                    ToggleFullscreen();
                else if (message.WebMessageAsJson == "\"exit-game\"")
                    Close();
                else if (message.WebMessageAsJson == "\"performance-sample\"")
                    ReportPerformance();
            };
            core.NavigationCompleted += (_, navigation) =>
            {
                if (!navigation.IsSuccess)
                    ShowError("无法载入游戏页面：" + navigation.WebErrorStatus);
                else
                    ReportWindowDpi();
            };
            var gameUrl = GameUrl;
#if GRAPHICS_PREVIEW
            gameUrl += "?build=" + File.GetLastWriteTimeUtc(Path.Combine(gameFiles, "index.html")).Ticks;
#endif
            core.Navigate(gameUrl);
            ToggleFullscreen();
            view.Focus();
        }
        catch (WebView2RuntimeNotFoundException)
        {
            ShowError("此电脑缺少 Microsoft Edge WebView2 Evergreen 运行时。请安装后重新打开游戏。");
        }
        catch (Exception error)
        {
            if (!IsDisposed) ShowError(error.Message);
        }
    }

    private async void ForwardMatchRequest(object sender, CoreWebView2WebResourceRequestedEventArgs args)
    {
        var request = args.Request;
        if (!IsGameUrl(request.Uri)) return;
        var path = new Uri(request.Uri).AbsolutePath;
        if (path != "/api/match" && path != "/cdn-cgi/trace") return;
        var core = (CoreWebView2)sender;
        var deferral = args.GetDeferral();
        try
        {
            var isMatch = path == "/api/match";
            if (request.Method != (isMatch ? "POST" : "GET"))
            {
                args.Response = core.Environment.CreateWebResourceResponse(null, 405, "Method Not Allowed", "Cache-Control: no-store");
                return;
            }
            using (var upstream = new HttpRequestMessage(isMatch ? HttpMethod.Post : HttpMethod.Get, MatchOrigin + path))
            {
                if (isMatch)
                {
                    string json;
                    using (var reader = new StreamReader(request.Content, Encoding.UTF8, false, 4096, true))
                        json = reader.ReadToEnd();
                    upstream.Content = new StringContent(json, Encoding.UTF8, "application/json");
                }
                using (var response = await MatchClient.SendAsync(upstream))
                {
                    if (IsDisposed) return;
                    var body = new MemoryStream(await response.Content.ReadAsByteArrayAsync(), false);
                    args.Response = core.Environment.CreateWebResourceResponse(body, (int)response.StatusCode, response.ReasonPhrase,
                        "Content-Type: " + (isMatch ? "application/json" : "text/plain") + "; charset=utf-8\r\nCache-Control: no-store");
                }
            }
        }
        catch (Exception)
        {
            if (!IsDisposed)
            {
                var body = new MemoryStream(Encoding.UTF8.GetBytes("{\"error\":\"本地启动器无法连接匹配服务，请检查网络后重试。\"}"));
                args.Response = core.Environment.CreateWebResourceResponse(body, 503, "Service Unavailable",
                    "Content-Type: application/json; charset=utf-8\r\nCache-Control: no-store");
            }
        }
        finally { deferral.Complete(); }
    }

    private static bool IsGameUrl(string value)
    {
        Uri uri;
        return Uri.TryCreate(value, UriKind.Absolute, out uri)
            && uri.Scheme == Uri.UriSchemeHttps && uri.Host == GameHost && uri.IsDefaultPort;
    }

    protected override void WndProc(ref Message message)
    {
        base.WndProc(ref message);
        if (message.Msg == WmDpiChanged && !IsDisposed) ReportWindowDpi();
    }

    private void ReportWindowDpi()
    {
        var core = view == null ? null : view.CoreWebView2;
        if (core != null && IsGameUrl(core.Source))
            core.PostWebMessageAsJson("{\"windowDpi\":" + GetDpiForWindow(Handle) + "}");
    }

    private async void ReportPerformance()
    {
        if (performanceBusy) return;
        performanceBusy = true;
        try
        {
            var sample = await Task.Run(() =>
            {
                if (performanceMonitor == null) performanceMonitor = new PerformanceMonitor();
                return performanceMonitor.Sample();
            });
            if (!IsDisposed && view.CoreWebView2 != null && IsGameUrl(view.CoreWebView2.Source))
                view.CoreWebView2.PostWebMessageAsJson(sample);
        }
        catch (Exception)
        {
            if (!IsDisposed && view.CoreWebView2 != null && IsGameUrl(view.CoreWebView2.Source))
                view.CoreWebView2.PostWebMessageAsJson("{\"performance\":{}}");
        }
        finally
        {
            performanceBusy = false;
            if (IsDisposed && performanceMonitor != null) performanceMonitor.Dispose();
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs args)
    {
        if (!performanceBusy && performanceMonitor != null) performanceMonitor.Dispose();
        base.OnFormClosed(args);
    }

    private void ToggleFullscreen()
    {
        if (fullscreen)
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            Bounds = windowedBounds;
        }
        else
        {
            var display = Screen.FromControl(this);
            windowedBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            WindowState = FormWindowState.Normal;
            FormBorderStyle = FormBorderStyle.None;
            Bounds = display.Bounds;
        }
        fullscreen = !fullscreen;
    }

    private void ShowError(string message)
    {
        MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }
}
