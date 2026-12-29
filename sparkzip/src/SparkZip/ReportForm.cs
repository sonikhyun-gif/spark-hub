using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace SparkZip
{
    /// <summary>
    /// "오류 신고": the user writes a line or two and sees, in the same window, exactly what goes along.
    /// Says "보냈습니다" only when the server answered that it has the report; otherwise it is kept and sent later.
    /// </summary>
    public sealed class ReportForm : Form
    {
        const int MaxText = 1000;
        const string KeptText = "지금은 보내지 못해 이 PC에 보관했습니다. 연결되면 보냅니다.\n(다음에 SparkZip을 실행할 때 다시 보냅니다)";
        readonly TextBox _text, _preview;
        readonly Label _state;
        readonly Button _send, _close;
        readonly string _context;
        bool _busy, _done;

        /// <summary>Replaced by the self-test so nothing goes to the real server.</summary>
        public Func<string, string, Reporter.UserResult> Sender =
            (text, context) => Reporter.SendUserReport(text, context, Reporter.FixServer, FixClient.ForApp(), FixClient.EnrollUrl);

        /// <param name="context">Where it was opened from ("압축 풀기 오류 창"); null for the plain menu entry.</param>
        public ReportForm(string context = null)
        {
            _context = context;
            Ui.Prepare(this);
            Text = "오류 신고 - SparkZip";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = false;
            BackColor = Color.White;
            ClientSize = new Size(460, 452);

            var title = new Label { Text = "무엇이 이상했나요?", Font = Ui.Bold(10.5f), Location = new Point(18, 14), Size = new Size(424, 22) };
            _text = new TextBox
            {
                Multiline = true, AcceptsReturn = true, ScrollBars = ScrollBars.Vertical, MaxLength = MaxText,
                Location = new Point(18, 40), Size = new Size(424, 92), BorderStyle = BorderStyle.FixedSingle, AccessibleName = "신고 내용",
            };
            var hint = new Label
            {
                Text = "한두 줄이면 됩니다. 이름, 전화번호, 파일 내용은 적지 마세요.\n파일 이름과 경로는 자동으로 지웁니다. 남은 것이 없는지 아래에서 봐 주세요.",
                ForeColor = Ui.Muted, Location = new Point(18, 138), Size = new Size(424, 36),
            };
            var also = new Label { Text = "보내는 내용", Font = Ui.Bold(9f), Location = new Point(18, 182), Size = new Size(424, 18) };
            _preview = new TextBox
            {
                Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Location = new Point(18, 204), Size = new Size(424, 160),
                BackColor = Ui.Surface, BorderStyle = BorderStyle.FixedSingle, TabStop = false, AccessibleName = "보내는 내용",
            };
            _state = new Label { Location = new Point(18, 372), Size = new Size(424, 34), ForeColor = Ui.Muted };
            _send = Ui.MakeButton("보내기", true);
            _send.Location = new Point(242, 410);
            _send.Click += (s, e) => Send();
            _close = Ui.MakeButton("취소");
            _close.Location = new Point(354, 410);
            _close.Click += (s, e) => Close();
            // Stack the parts by measured height, so nothing is cut off at 125% or 150% display scaling.
            int y = title.Top;
            Action<Control, int, int> place = (c, h, gap) => { c.SetBounds(18, y, 424, h); y += h + gap; };
            place(title, Ui.TextHeight(title.Text, title.Font, 424), 4);
            place(_text, 92, 6);
            place(hint, Ui.TextHeight(hint.Text, hint.Font, 424), 8);
            place(also, Ui.TextHeight(also.Text, also.Font, 424), 4);
            place(_preview, 160, 8);
            place(_state, Ui.TextHeight(KeptText, _state.Font, 424), 4);
            _send.Top = _close.Top = y;
            ClientSize = new Size(460, y + Math.Max(30, _send.PreferredSize.Height) + 12);
            _close.Left = 442 - Math.Max(88, _close.PreferredSize.Width);
            _send.Left = _close.Left - 10 - Math.Max(88, _send.PreferredSize.Width);
            Controls.AddRange(new Control[] { title, _text, hint, also, _preview, _state, _send, _close });
            CancelButton = _close;
            _text.TextChanged += (s, e) => Refresh_();
            Shown += (s, e) => { Activate(); _text.Focus(); };
            Refresh_();
        }

        public string Typed { get { return _text.Text; } set { _text.Text = value; } }
        public string PreviewText { get { return _preview.Text; } }
        public string StateText { get { return _state.Text; } }

        void Refresh_()
        {
            string t = Privacy.Clean(_text.Text.Trim());
            string recent = Privacy.Clean(Recent.Text);
            string all = "적은 글: " + (t.Length > 0 ? t : "(아직 없음)") + "\n\n" + Reporter.StatusText(_context)
                + "\nPC 이름: " + Environment.MachineName
                + "\n최근 동작:" + (recent.Length > 0 ? "\n" + recent : " 없음");
            _preview.Text = all.Replace("\r", "").Replace("\n", "\r\n");
            // From an error window the error itself says enough; otherwise a word from the user is needed.
            _send.Enabled = !_busy && !_done && (t.Length > 0 || _context != null);
        }

        public void Send()
        {
            if (_busy || _done) return;
            _busy = true;
            _text.ReadOnly = true;
            _send.Enabled = false;
            _close.Text = "닫기";
            _state.ForeColor = Ui.Muted;
            _state.Text = "보내는 중입니다...";
            string text = _text.Text, context = _context;
            // Not a background thread: closing the window (or SparkZip) lets the send finish; every step has a time limit.
            new Thread(() =>
            {
                Reporter.UserResult r;
                try { r = Sender(text, context); } catch { r = Reporter.UserResult.NotSaved; }
                try { BeginInvoke((Action)(() => Done(r))); } catch { }
            }) { IsBackground = false }.Start();
        }

        void Done(Reporter.UserResult r)
        {
            _busy = false;
            _done = r != Reporter.UserResult.NotSaved;
            _state.ForeColor = r == Reporter.UserResult.Sent ? Color.FromArgb(16, 137, 62) : r == Reporter.UserResult.Kept || r == Reporter.UserResult.HandedOver ? SystemColors.ControlText : Color.Firebrick;
            _state.Text = r == Reporter.UserResult.Sent ? "보냈습니다. 고맙습니다."
                : r == Reporter.UserResult.Kept ? KeptText
                : r == Reporter.UserResult.HandedOver ? "다른 SparkZip 창이 이 신고를 이어서 처리했습니다."
                : r == Reporter.UserResult.Refused ? "서버가 이 신고를 받지 않았습니다. SparkZip을 업데이트한 뒤 다시 보내 주세요."
                : "신고를 저장하지 못했습니다. 디스크 공간을 확인한 뒤 다시 보내 주세요.";
            if (!_done) _text.ReadOnly = false;
            _send.Enabled = !_done;
            if (_done) _close.Focus();
        }

        public static void Open(IWin32Window owner, string context = null)
        {
            using (var f = new ReportForm(context))
            {
                f.StartPosition = owner == null ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent;
                f.ShowInTaskbar = owner == null;
                f.ShowDialog(owner);
            }
        }
    }
}
