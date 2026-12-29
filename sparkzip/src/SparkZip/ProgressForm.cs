using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace SparkZip
{
    /// <summary>Runs a queue of jobs on a worker thread and shows progress.</summary>
    public sealed class ProgressForm : Form
    {
        readonly List<Job> _jobs;
        readonly Label _title, _file, _stats;
        readonly ProgressBar _bar;
        readonly Button _cancel, _report;
        readonly TextBox _log;
        readonly CancellationTokenSource _cts = new CancellationTokenSource();
        readonly Stopwatch _watch = new Stopwatch();
        readonly System.Windows.Forms.Timer _tick;
        volatile int _pct;
        volatile string _curFile = "";
        int _index;
        bool _finished;

        public bool AnyFailed { get; private set; }
        public List<Job> Jobs { get { return _jobs; } }

        public ProgressForm(List<Job> jobs)
        {
            _jobs = jobs;
            Ui.Prepare(this);
            Text = "SparkZip";
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            BackColor = Color.White;
            ClientSize = new Size(460, 170);

            var logo = new PictureBox { Image = Ui.AppBitmap(32), SizeMode = PictureBoxSizeMode.Zoom, Location = new Point(18, 18), Size = new Size(32, 32) };
            _title = new Label { Location = new Point(62, 16), Size = new Size(380, 22), Font = Ui.Bold(10.5f), AutoEllipsis = true };
            _file = new Label { Location = new Point(62, 40), Size = new Size(380, 18), ForeColor = Ui.Muted, AutoEllipsis = true };
            _bar = new ProgressBar { Location = new Point(18, 72), Size = new Size(424, 18), Maximum = 1000, Style = ProgressBarStyle.Continuous };
            _stats = new Label { Location = new Point(18, 98), Size = new Size(300, 18), ForeColor = Ui.Muted };
            _cancel = Ui.MakeButton("취소");
            _cancel.Location = new Point(354, 124);
            _cancel.Click += (s, e) => OnCancelOrClose();
            _report = Ui.MakeButton("오류 신고");
            _report.Location = new Point(18, 256);
            _report.Visible = false;
            _report.Click += (s, e) => ReportForm.Open(this, (_jobs[0].IsExtract ? "압축 풀기" : "압축하기") + " 오류 창");
            _log = new TextBox
            {
                Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Visible = false,
                Location = new Point(18, 124), Size = new Size(424, 120), BackColor = Ui.Surface, BorderStyle = BorderStyle.FixedSingle,
            };
            Controls.AddRange(new Control[] { logo, _title, _file, _bar, _stats, _cancel, _log, _report });
            CancelButton = _cancel;

            _tick = new System.Windows.Forms.Timer { Interval = 100 };
            _tick.Tick += (s, e) => Refresh_();
            Refresh_();
            FormClosing += (s, e) =>
            {
                if (!_finished)
                {
                    e.Cancel = true;
                    OnCancelOrClose();
                }
            };
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            Activate();
            _watch.Start();
            _tick.Start();
            Refresh_();
            var t = new Thread(Worker) { IsBackground = true };
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
        }

        void OnCancelOrClose()
        {
            if (_finished) { Close(); return; }
            _cancel.Enabled = false;
            _cancel.Text = "취소하는 중...";
            _cts.Cancel();
        }

        void Refresh_()
        {
            if (_finished) return;
            int n = _jobs.Count;
            int i = Math.Min(_index, n - 1);
            var job = _jobs[i];
            _title.Text = job.Title + (n > 1 ? "  (" + (i + 1) + "/" + n + ")" : "");
            string f = _curFile;
            _file.Text = string.IsNullOrEmpty(f) ? job.Subject : job.Subject + "  ·  " + f;
            double overall = n == 0 ? 0 : (i + _pct / 100.0) / n;
            _bar.Value = Math.Max(0, Math.Min(1000, (int)(overall * 1000)));
            var el = _watch.Elapsed;
            _stats.Text = (int)(overall * 100) + "%   ·   경과 " + (el.TotalHours >= 1 ? el.ToString(@"h\:mm\:ss") : el.ToString(@"m\:ss"));
            Text = (int)(overall * 100) + "% - SparkZip";
        }

        void Worker()
        {
            var errors = new StringBuilder();
            bool cancelled = false;
            var ctx = new JobContext
            {
                Token = _cts.Token,
                Progress = (p, f) => { _pct = p; if (!string.IsNullOrEmpty(f)) _curFile = f; },
                AskPassword = (archive, retry) =>
                {
                    string pw = null;
                    Invoke((Action)(() => pw = Ui.AskPassword(this, archive, retry)));
                    return pw;
                },
            };
            for (_index = 0; _index < _jobs.Count; _index++)
            {
                if (_cts.IsCancellationRequested) { cancelled = true; break; }
                _pct = 0; _curFile = "";
                var job = _jobs[_index];
                RunResult r;
                var log = OpLog.Start(job.Operation, job.Subject);
                OpLog.Current = log;
                Exception crash = null;
                try { r = job.Execute(ctx); }
                catch (Exception ex) { crash = ex; r = new RunResult { ExitCode = 2, Error = ex.Message }; }
                finally { OpLog.Current = null; }
                if (crash != null) log.Fail(crash.GetType().Name + ": " + crash.Message, crash.ToString(), "crash");
                else if (r.Ok || r.Cancelled || r.WrongPassword || UserCaused(r)) log.Success();
                else log.Fail(ReportSummary(r), Privacy.EngineText(r.Error));
                Recent.Add((job.IsExtract ? "풀기" : "압축하기") + " (" + job.Operation + "): " + (r.Ok ? "끝남" : r.Cancelled ? "취소" : r.WrongPassword ? "암호 틀림" : "실패"));
                if (r.Cancelled) { cancelled = true; job.ResultPath = null; break; }
                if (!r.Ok)
                {
                    AnyFailed = true;
                    job.ResultPath = null;
                    errors.AppendLine("■ " + job.Subject);
                    errors.AppendLine(Friendly(r));
                    errors.AppendLine();
                }
                else if (r.ExitCode == 1 && r.Error.Length > 0)
                {
                    errors.AppendLine("■ " + job.Subject + " (경고)");
                    errors.AppendLine(r.Error.Trim());
                    errors.AppendLine();
                }
            }
            try { BeginInvoke((Action)(() => Finish(errors.ToString(), cancelled))); } catch { }
        }

        /// <summary>Failures that are about the user's files or PC, not SparkZip bugs: not reported.</summary>
        static bool UserCaused(RunResult r)
        {
            string e = r.Error;
            return e.IndexOf("There is not enough space", StringComparison.OrdinalIgnoreCase) >= 0
                || e.IndexOf("파일을 찾을 수 없습니다", StringComparison.Ordinal) >= 0;
        }

        /// <summary>One line saying what kind of failure it was, without file names.</summary>
        internal static string ReportSummary(RunResult r)
        {
            string s = Privacy.EngineText(Friendly(r).Split('\n')[0]);
            return s.Length == 0 || s[0] == '(' ? "알 수 없는 오류 (코드 " + r.ExitCode + ")" : s;
        }

        static string Friendly(RunResult r)
        {
            string e = r.Error.Trim();
            if (r.WrongPassword) return "암호가 올바르지 않습니다.";
            if (e.IndexOf("Cannot open the file as archive", StringComparison.OrdinalIgnoreCase) >= 0
                || e.IndexOf("Can not open the file as archive", StringComparison.OrdinalIgnoreCase) >= 0)
                return "압축 파일로 열 수 없습니다. 지원하지 않는 형식이거나 손상된 파일입니다.";
            if (e.IndexOf("There is not enough space", StringComparison.OrdinalIgnoreCase) >= 0)
                return "디스크 공간이 부족합니다.";
            if (e.IndexOf("Missing volume", StringComparison.OrdinalIgnoreCase) >= 0 || e.IndexOf("Unexpected end of archive", StringComparison.OrdinalIgnoreCase) >= 0)
                return "분할 압축 파일의 일부가 없거나 파일이 잘렸습니다.\n" + e;
            if (e.IndexOf("CRC Failed", StringComparison.OrdinalIgnoreCase) >= 0 || e.IndexOf("Data Error", StringComparison.OrdinalIgnoreCase) >= 0)
                return "압축 파일이 손상되었습니다.\n" + e;
            return e.Length == 0 ? "알 수 없는 오류 (코드 " + r.ExitCode + ")" : e;
        }

        void Finish(string errors, bool cancelled)
        {
            _finished = true;
            _tick.Stop();
            if (!cancelled && !AnyFailed)
            {
                _bar.Value = 1000;
                bool extract = _jobs.Count > 0 && _jobs[0].IsExtract;
                bool openAfter = extract ? Settings.OpenFolderAfterExtract : Settings.OpenFolderAfterCompress;
                if (openAfter)
                {
                    var first = _jobs.Find(j => j.ResultPath != null);
                    if (first != null)
                    {
                        if (Directory.Exists(first.ResultPath) && extract) Ui.OpenFolder(first.ResultPath);
                        else Ui.RevealInExplorer(first.ResultPath);
                    }
                }
            }
            if (cancelled && errors.Length == 0) { Close(); return; }
            if (errors.Length == 0 && Settings.CloseWhenDone) { Close(); return; }

            _title.Text = cancelled ? "작업을 취소했습니다" : AnyFailed ? "일부 작업을 완료하지 못했습니다" : "완료했습니다";
            _title.ForeColor = AnyFailed ? Color.Firebrick : SystemColors.ControlText;
            _file.Text = _jobs.Count == 1 ? _jobs[0].Subject : _jobs.Count + "개 작업";
            _stats.Text = "걸린 시간 " + _watch.Elapsed.ToString(@"m\:ss");
            Text = "SparkZip";
            _cancel.Enabled = true;
            _cancel.Text = "닫기";
            if (errors.Length > 0)
            {
                _log.Text = errors.Replace("\r", "").Replace("\n", "\r\n");
                _log.Visible = true;
                ClientSize = new Size(460, 300);
                _cancel.Location = new Point(354, 256);
                _report.Visible = AnyFailed;
            }
            Activate();
        }
    }
}
