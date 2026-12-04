using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("LabPulse")]
[assembly: System.Reflection.AssemblyProduct("LabPulse")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]

namespace LabPulseDesktop
{
    internal static class Program
    {
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr handle, int state);

        [STAThread]
        private static void Main()
        {
            bool first;
            using (var instance = new Mutex(true, @"Local\LabPulse.Desktop.v1", out first))
            {
                if (!first)
                {
                    using (var current = Process.GetCurrentProcess())
                    {
                        foreach (var other in Process.GetProcessesByName(current.ProcessName))
                        using (other)
                        {
                            if (other.Id == current.Id || other.SessionId != current.SessionId) continue;
                            IntPtr window = other.MainWindowHandle;
                            if (window == IntPtr.Zero) continue;
                            if (IsIconic(window)) ShowWindow(window, 9);
                            SetForegroundWindow(window);
                            break;
                        }
                    }
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try { using (var window = new WorkspaceWindow()) Application.Run(window); }
                catch (Exception error) { MessageBox.Show(error.Message, "LabPulse", MessageBoxButtons.OK, MessageBoxIcon.Error); }
            }
        }
    }

    internal sealed class WorkspaceWindow : Form
    {
        private readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill, Visible = false };
        private readonly Label status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Text = "正在打开 LabPulse…" };
        private readonly LocalServer server = new LocalServer();
        private readonly MenuItem dataFolder = new MenuItem("打开本地数据文件夹(&O)");
        private readonly string dataDirectory;
        private readonly string profileDirectory;
        private bool closing;

        public WorkspaceWindow()
        {
            Text = "LabPulse";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(640, 460);
            Rectangle area = Screen.FromPoint(Cursor.Position).WorkingArea;
            Size = new Size(Math.Min(1320, area.Width), Math.Min(900, area.Height));
            string local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LabPulse");
            string configuredData = Environment.GetEnvironmentVariable("LABPULSE_DATA_DIR");
            dataDirectory = String.IsNullOrWhiteSpace(configuredData) ? Path.Combine(local, "Data") : Path.GetFullPath(configuredData);
            profileDirectory = Path.Combine(local, "WebView2");
            var menu = new MainMenu();
            var file = new MenuItem("文件(&F)");
            dataFolder.Enabled = false;
            dataFolder.Click += delegate {
                try { Process.Start(new ProcessStartInfo(dataDirectory) { UseShellExecute = true }); }
                catch (Win32Exception error) { MessageBox.Show(this, error.Message, Text); }
            };
            file.MenuItems.Add(dataFolder);
            menu.MenuItems.Add(file);
            Menu = menu;
            Controls.Add(view);
            Controls.Add(status);
        }

        protected override async void OnShown(EventArgs args)
        {
            base.OnShown(args);
            try
            {
                Directory.CreateDirectory(dataDirectory);
                dataFolder.Enabled = true;
                Uri origin = await server.StartAsync(dataDirectory);
                if (closing) return;
                var environment = await CoreWebView2Environment.CreateAsync(null, profileDirectory);
                if (closing) return;
                await view.EnsureCoreWebView2Async(environment);
                if (closing) return;
                var core = view.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.IsWebMessageEnabled = false;
                core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs step) {
                    step.Cancel = !SameOrigin(origin, step.Uri);
                };
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs link) {
                    link.Handled = true;
                    if (!link.IsUserInitiated) return;
                    if (SameOrigin(origin, link.Uri)) core.Navigate(link.Uri);
                    else
                    {
                        Uri target;
                        if (Uri.TryCreate(link.Uri, UriKind.Absolute, out target) && target.Scheme == Uri.UriSchemeHttps)
                            try { Process.Start(new ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true }); }
                            catch (Win32Exception error) { MessageBox.Show(this, error.Message, Text); }
                    }
                };
                core.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs page) {
                    if (closing || page.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                    if (page.IsSuccess) { status.Visible = false; view.Visible = true; view.Focus(); }
                    else ShowFailure("无法打开本次工作区。请关闭 LabPulse 后重试。\n" + page.WebErrorStatus);
                };
                server.UnexpectedExit += delegate {
                    if (IsHandleCreated && !IsDisposed)
                        try { BeginInvoke((Action)(() => { if (!closing) ShowFailure("本地服务已停止。请关闭 LabPulse 后重新打开。"); })); }
                        catch (InvalidOperationException) { }
                };
                server.CheckRunning();
                core.Navigate(origin.AbsoluteUri);
            }
            catch (WebView2RuntimeNotFoundException) { if (!closing) { server.Dispose(); ShowFailure("此电脑缺少 Microsoft Edge WebView2 Runtime。请安装 Windows x64 版 Evergreen Runtime 后重新打开 LabPulse。\nhttps://developer.microsoft.com/microsoft-edge/webview2/"); } }
            catch (Exception error) { if (!closing) { server.Dispose(); ShowFailure("打开 LabPulse 失败。\n" + error.Message); } }
        }

        private static bool SameOrigin(Uri origin, string value)
        {
            Uri uri;
            return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.Scheme == origin.Scheme &&
                uri.Host == origin.Host && uri.Port == origin.Port && String.IsNullOrEmpty(uri.UserInfo);
        }

        private void ShowFailure(string message)
        {
            view.Visible = false;
            status.Text = message;
            status.Visible = true;
        }

        protected override void OnFormClosed(FormClosedEventArgs args)
        {
            closing = true;
            server.Dispose();
            base.OnFormClosed(args);
        }
    }

    internal sealed class LocalServer : IDisposable
    {
        private const string ReadyPrefix = "LABPULSE_READY=";
        private Process process;
        private ProcessJob job;
        private readonly TaskCompletionSource<Uri> ready = new TaskCompletionSource<Uri>(TaskCreationOptions.RunContinuationsAsynchronously);
        public event Action UnexpectedExit;

        public async Task<Uri> StartAsync(string data)
        {
            string runtime = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "runtime");
            var start = new ProcessStartInfo(Path.Combine(runtime, "node.exe"), "server.js") {
                WorkingDirectory = runtime, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            start.EnvironmentVariables["HOST"] = "127.0.0.1";
            start.EnvironmentVariables["PORT"] = "0";
            start.EnvironmentVariables["LABPULSE_DATA_DIR"] = data;
            process = new Process { StartInfo = start, EnableRaisingEvents = true };
            string errorLine = null;
            process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                if (!String.IsNullOrWhiteSpace(line.Data)) Interlocked.Exchange(ref errorLine, line.Data);
            };
            process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs line) {
                if (line.Data == null || !line.Data.StartsWith(ReadyPrefix, StringComparison.Ordinal)) return;
                Uri uri;
                if (Uri.TryCreate(line.Data.Substring(ReadyPrefix.Length), UriKind.Absolute, out uri) &&
                    uri.Scheme == Uri.UriSchemeHttp && uri.Host == "127.0.0.1" && uri.Port > 0 && String.IsNullOrEmpty(uri.UserInfo))
                    ready.TrySetResult(uri);
            };
            process.Exited += delegate {
                ready.TrySetException(new IOException("本地服务已退出。" + Volatile.Read(ref errorLine)));
                var notify = UnexpectedExit;
                if (notify != null) notify();
            };
            job = new ProcessJob();
            process.Start();
            job.Add(process);
            process.BeginErrorReadLine();
            process.BeginOutputReadLine();
            if (await Task.WhenAny(ready.Task, Task.Delay(20000)) != ready.Task)
                throw new TimeoutException("本地服务启动超时。" + Volatile.Read(ref errorLine));
            return await ready.Task;
        }

        public void CheckRunning()
        {
            if (process.HasExited) throw new IOException("本地服务已退出。");
        }

        public void Dispose()
        {
            if (process != null)
            {
                try { if (!process.HasExited) process.Kill(); }
                catch (InvalidOperationException) { }
                catch (Win32Exception) { }
                process.Dispose();
                process = null;
            }
            if (job != null) { job.Dispose(); job = null; }
        }
    }
}
