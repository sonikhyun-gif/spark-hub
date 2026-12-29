using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace SparkZip
{
    /// <summary>"업데이트 확인" window: check → show what's new → download → install and restart.</summary>
    public sealed class UpdateForm : Form
    {
        readonly Label _title, _sub;
        readonly TextBox _notes;
        readonly ProgressBar _bar;
        readonly Button _go, _close;
        readonly CancellationTokenSource _cts = new CancellationTokenSource();
        UpdateInfo _info;
        bool _busy;

        /// <summary>Set by the self-test: install without restarting and without asking.</summary>
        public bool NoRestart;
        /// <summary>Opened without a click: an Enter or Space meant for the main window must not start the update.</summary>
        public bool ByItself;
        public string Error { get; private set; }
        public bool Launched { get; private set; }
        public System.Diagnostics.Process SetupProcess { get; private set; }

        public UpdateForm(UpdateInfo known = null)
        {
            _info = known;
            Ui.Prepare(this);
            Text = "업데이트 - SparkZip";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = false;
            BackColor = Color.White;
            ClientSize = new Size(440, 290);

            var logo = new PictureBox { Image = Ui.AppBitmap(32), SizeMode = PictureBoxSizeMode.Zoom, Location = new Point(18, 18), Size = new Size(32, 32) };
            _title = new Label { Location = new Point(62, 16), Size = new Size(360, 22), Font = Ui.Bold(10.5f), Text = "업데이트 확인 중..." };
            _sub = new Label { Location = new Point(62, 40), Size = new Size(360, 18), ForeColor = Ui.Muted, Text = "지금 버전 " + Updater.CurrentText };
            _notes = new TextBox
            {
                Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Location = new Point(18, 70), Size = new Size(404, 130),
                BackColor = Ui.Surface, BorderStyle = BorderStyle.FixedSingle,
            };
            _bar = new ProgressBar { Location = new Point(18, 210), Size = new Size(404, 14), Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 30 };
            _go = Ui.MakeButton("지금 업데이트", true);
            _go.Location = new Point(222, 242);
            _go.Visible = false;
            _go.Click += (s, e) => Install();
            _close = Ui.MakeButton("나중에");
            _close.Location = new Point(334, 242);
            _close.Click += (s, e) => { _cts.Cancel(); Close(); };
            Controls.AddRange(new Control[] { logo, _title, _sub, _notes, _bar, _go, _close });
            CancelButton = _close;
            FormClosing += (s, e) => _cts.Cancel();
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            if (_info != null) ShowInfo(); else StartCheck();
        }

        void StartCheck()
        {
            new Thread(() =>
            {
                UpdateInfo info = null; Exception err = null;
                try { info = Updater.CheckDefault(); } catch (Exception ex) { err = ex; }
                try
                {
                    BeginInvoke((Action)(() =>
                    {
                        if (err != null) { Fail("업데이트 서버에 연결하지 못했습니다.", "인터넷 연결을 확인한 뒤 다시 시도하세요."); return; }
                        _info = info;
                        ShowInfo();
                    }));
                }
                catch { }
            }) { IsBackground = true }.Start();
        }

        void ShowInfo()
        {
            _bar.Style = ProgressBarStyle.Continuous;
            _bar.Value = 0;
            if (!Updater.IsNewer(_info))
            {
                _title.Text = "최신 버전을 쓰고 있습니다";
                _sub.Text = "지금 버전 " + Updater.CurrentText + "  ·  최신 " + _info.Version.ToString(3);
                _notes.Text = Lines(_info.Notes);
                _bar.Visible = false;
                _close.Text = "닫기";
                return;
            }
            _title.Text = "새 버전 " + _info.Version.ToString(3) + "이 있습니다";
            _sub.Text = "지금 버전 " + Updater.CurrentText + "  →  " + _info.Version.ToString(3);
            _notes.Text = _info.Notes.Length > 0 ? Lines(_info.Notes) : "변경 내용이 없습니다.";
            _go.Visible = true;
            if (ByItself) _close.Focus(); else AcceptButton = _go;
            _bar.Visible = false;
            if (NoRestart) Install();
        }

        static string Lines(string s) { return (s ?? "").Replace("\r", "").Replace("\n", "\r\n"); }

        void Fail(string title, string detail)
        {
            Error = title + " " + detail;
            _busy = false;
            _close.Text = "닫기";
            _title.Text = title;
            _title.ForeColor = Color.Firebrick;
            _notes.Text = Lines(detail);
            _bar.Visible = false;
            _go.Enabled = true;
            _close.Enabled = true;
        }

        void Install()
        {
            if (_busy) return;
            _busy = true;
            _go.Enabled = false;
            _title.Text = "내려받는 중...";
            _bar.Visible = true;
            _bar.Style = ProgressBarStyle.Continuous;
            var info = _info;
            new Thread(() =>
            {
                string exe = null; Exception err = null;
                try { exe = Updater.Download(info, p => { try { BeginInvoke((Action)(() => _bar.Value = Math.Max(0, Math.Min(100, p)))); } catch { } }, _cts.Token); }
                catch (Exception ex) { err = ex; }
                try
                {
                    BeginInvoke((Action)(() =>
                    {
                        if (err is OperationCanceledException) return;
                        if (err != null)
                        {
                            if (!(err is System.Net.WebException))
                                Reporter.Save(Guid.NewGuid().ToString(), "operation", "update", "업데이트 실패: " + err.Message, err.ToString(), "");
                            Fail("업데이트하지 못했습니다.", err is System.Net.WebException ? "내려받는 중에 연결이 끊겼습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요." : err.Message);
                            return;
                        }
                        _title.Text = "설치하는 중...";
                        try
                        {
                            SetupProcess = Updater.Launch(exe, !NoRestart);
                            Launched = true;
                        }
                        catch (Exception ex) { Fail("업데이트하지 못했습니다.", ex.Message); return; }
                        if (NoRestart) { Close(); return; }
                        // The new version replaces this one as soon as we exit.
                        Application.Exit();
                        Environment.Exit(0);
                    }));
                }
                catch { }
            }) { IsBackground = true }.Start();
        }

        /// <summary>True the first time today a given version is found: show the window. After that the status bar notice is enough.</summary>
        public static bool ShouldAsk(UpdateInfo info)
        {
            string now = info.Version.ToString(3) + "|" + DateTime.Today.ToString("yyyy-MM-dd");
            if (Settings.LastUpdateNotice == now) return false;
            Settings.LastUpdateNotice = now;
            return true;
        }

        /// <summary>Background check for the main window; calls back on the UI thread only when a newer version exists.</summary>
        public static void CheckQuietly(Control owner, Action<UpdateInfo> onNewer)
        {
            if (!Settings.AutoCheckUpdates) return;
            new Thread(() =>
            {
                try
                {
                    var info = Updater.CheckDefault();
                    owner.BeginInvoke((Action)(() =>
                    {
                        if (Updater.IsNewer(info)) onNewer(info);
                    }));
                }
                catch { }
            }) { IsBackground = true }.Start();
        }
    }
}
