using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace SparkZip
{
    /// <summary>"압축하기..." dialog: name, format, level, password, split.</summary>
    public sealed class CompressDialog : Form
    {
        readonly List<string> _inputs;
        readonly TextBox _path, _pw, _pw2;
        readonly ComboBox _format, _level, _split;
        readonly CheckBox _encNames, _showPw;
        readonly Label _pwNote;

        static readonly string[] FormatNames = { "ZIP", "7Z", "TAR", "TAR.GZ", "TAR.BZ2", "TAR.XZ" };
        static readonly int[] Levels = { 0, 1, 5, 7, 9 };
        static readonly string[] LevelNames = { "저장 (압축 안 함)", "빠르게", "보통", "높게", "최고" };

        public CompressOptions Result { get; private set; }

        public CompressDialog(List<string> inputs)
        {
            _inputs = inputs;
            Ui.Prepare(this);
            Text = "압축하기 - SparkZip";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = false;
            BackColor = Color.White;
            ClientSize = new Size(520, 392);

            var header = new Panel { Dock = DockStyle.Top, Height = 64, BackColor = Ui.Surface };
            var logo = new PictureBox { Image = Ui.AppBitmap(32), SizeMode = PictureBoxSizeMode.Zoom, Location = new Point(18, 16), Size = new Size(32, 32) };
            var h1 = new Label { Text = "새 압축 파일 만들기", Font = Ui.Bold(11f), Location = new Point(60, 12), AutoSize = true };
            var h2 = new Label { Text = Summary(inputs), ForeColor = Ui.Muted, Location = new Point(61, 36), Size = new Size(440, 18), AutoEllipsis = true };
            header.Controls.AddRange(new Control[] { logo, h1, h2 });

            int y = 82, lx = 20, cx = 120, w = 380;
            Func<string, Label> L = t => { var l = new Label { Text = t, Location = new Point(lx, y + 4), AutoSize = true }; Controls.Add(l); return l; };

            L("파일 이름");
            _path = new TextBox { Location = new Point(cx, y), Width = w - 34 };
            var browse = new Button { Text = "…", Location = new Point(cx + w - 30, y - 1), Size = new Size(30, _path.Height + 2), FlatStyle = FlatStyle.System };
            browse.Click += (s, e) => Browse();
            Controls.AddRange(new Control[] { _path, browse });
            y += 38;

            L("압축 형식");
            _format = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Location = new Point(cx, y), Width = 150 };
            _format.Items.AddRange(FormatNames);
            Controls.Add(_format);
            var fmtNote = new Label { Text = "ZIP: 어디서나 열림 · 7Z: 가장 작게", ForeColor = Ui.Muted, Location = new Point(cx + 160, y + 4), AutoSize = true };
            Controls.Add(fmtNote);
            y += 36;

            L("압축 레벨");
            _level = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Location = new Point(cx, y), Width = 150 };
            _level.Items.AddRange(LevelNames);
            Controls.Add(_level);
            y += 36;

            L("분할 압축");
            _split = new ComboBox { Location = new Point(cx, y), Width = 150 };
            _split.Items.AddRange(new object[] { "사용 안 함", "10MB", "100MB", "700MB", "1GB", "4GB" });
            _split.SelectedIndex = 0;
            Controls.Add(_split);
            Controls.Add(new Label { Text = "예: 250MB, 2GB", ForeColor = Ui.Muted, Location = new Point(cx + 160, y + 4), AutoSize = true });
            y += 44;

            var sep = new Label { BorderStyle = BorderStyle.Fixed3D, Location = new Point(lx, y), Size = new Size(480, 2) };
            Controls.Add(sep);
            y += 14;

            L("암호");
            _pw = new TextBox { Location = new Point(cx, y), Width = 180, UseSystemPasswordChar = true };
            _showPw = new CheckBox { Text = "암호 표시", Location = new Point(cx + 196, y + 2), AutoSize = true };
            Controls.AddRange(new Control[] { _pw, _showPw });
            y += 32;
            L("암호 확인");
            _pw2 = new TextBox { Location = new Point(cx, y), Width = 180, UseSystemPasswordChar = true };
            Controls.Add(_pw2);
            y += 32;
            _encNames = new CheckBox { Text = "파일 이름도 암호화 (7Z)", Location = new Point(cx, y), AutoSize = true, Checked = true };
            _pwNote = new Label { ForeColor = Ui.Muted, Location = new Point(cx + 196, y + 2), AutoSize = true };
            Controls.AddRange(new Control[] { _encNames, _pwNote });

            _showPw.CheckedChanged += (s, e) => { _pw.UseSystemPasswordChar = _pw2.UseSystemPasswordChar = !_showPw.Checked; _pw2.Enabled = !_showPw.Checked; };

            var ok = Ui.MakeButton("압축 시작", true);
            var cancel = Ui.MakeButton("취소");
            ok.Location = new Point(312, 346); cancel.Location = new Point(416, 346);
            cancel.DialogResult = DialogResult.Cancel;
            ok.Click += (s, e) => Accept();
            Controls.AddRange(new Control[] { header, ok, cancel });
            AcceptButton = ok; CancelButton = cancel;

            var fmt = Settings.DefaultFormat;
            _format.SelectedIndex = (int)fmt;
            int li = Array.IndexOf(Levels, Settings.DefaultLevel);
            _level.SelectedIndex = li < 0 ? 2 : li;
            _path.Text = ArchiveNames.UniqueFile(ArchiveNames.DefaultArchivePath(inputs, fmt));
            _format.SelectedIndexChanged += (s, e) => OnFormatChanged();
            OnFormatChanged();
            Shown += (s, e) => { Activate(); _path.Focus(); SelectStem(); };
        }

        static string Summary(List<string> inputs)
        {
            if (inputs.Count == 1) return Path.GetFileName(inputs[0].TrimEnd('\\'));
            return Path.GetFileName(inputs[0].TrimEnd('\\')) + " 외 " + (inputs.Count - 1) + "개 항목";
        }

        CompressFormat Fmt { get { return (CompressFormat)Math.Max(0, _format.SelectedIndex); } }

        void SelectStem()
        {
            string name = Path.GetFileName(_path.Text);
            int start = _path.Text.Length - name.Length;
            string ext = CompressOptions.Extension(Fmt);
            int len = name.EndsWith(ext, StringComparison.OrdinalIgnoreCase) ? name.Length - ext.Length : name.Length;
            _path.Select(start, len);
        }

        void OnFormatChanged()
        {
            var f = Fmt;
            // Swap the extension in the file name.
            string p = _path.Text.Trim();
            foreach (var known in new[] { ".tar.gz", ".tar.bz2", ".tar.xz", ".zip", ".7z", ".tar" })
                if (p.EndsWith(known, StringComparison.OrdinalIgnoreCase)) { p = p.Substring(0, p.Length - known.Length); break; }
            _path.Text = p + CompressOptions.Extension(f);

            bool pw = CompressOptions.SupportsPassword(f);
            _pw.Enabled = _pw2.Enabled = _showPw.Enabled = pw;
            _encNames.Enabled = f == CompressFormat.SevenZip;
            _pwNote.Text = pw ? (f == CompressFormat.Zip ? "ZIP은 AES-256으로 암호화" : "") : "이 형식은 암호를 지원하지 않음";
            _level.Enabled = f != CompressFormat.Tar;
            _split.Enabled = f == CompressFormat.Zip || f == CompressFormat.SevenZip || f == CompressFormat.Tar;
        }

        void Browse()
        {
            using (var d = new SaveFileDialog())
            {
                d.Title = "압축 파일 저장 위치";
                d.FileName = Path.GetFileName(_path.Text);
                try { d.InitialDirectory = Path.GetDirectoryName(_path.Text); } catch { }
                d.Filter = FormatNames[_format.SelectedIndex] + " 파일|*" + CompressOptions.Extension(Fmt) + "|모든 파일|*.*";
                d.OverwritePrompt = false;
                if (d.ShowDialog(this) == DialogResult.OK) _path.Text = d.FileName;
            }
        }

        static string ParseSplit(string s)
        {
            s = (s ?? "").Trim().ToUpperInvariant().Replace(" ", "");
            if (s.Length == 0 || s == "사용안함") return null;
            long mult = 1;
            if (s.EndsWith("GB") || s.EndsWith("G")) mult = 1024;
            else if (s.EndsWith("KB") || s.EndsWith("K")) mult = -1;
            string num = s.TrimEnd('B', 'G', 'M', 'K');
            double v;
            if (!double.TryParse(num, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out v) || v <= 0) return "";
            if (mult == -1) return Math.Max(1, (long)v) + "k";
            long mb = (long)Math.Round(v * mult);
            if (mult == 1024 && v == 4) mb = 4092; // FAT32-safe 4GB
            return Math.Max(1, mb) + "m";
        }

        void Accept()
        {
            string path = _path.Text.Trim();
            if (path.Length == 0) { Ui.Error(this, "파일 이름을 입력하세요."); return; }
            try
            {
                if (!Path.IsPathRooted(path)) path = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(_inputs[0].TrimEnd('\\'))), path);
                path = Path.GetFullPath(path);
            }
            catch { Ui.Error(this, "파일 이름이 올바르지 않습니다."); return; }

            foreach (var i in _inputs)
                if (string.Equals(Path.GetFullPath(i.TrimEnd('\\')), path, StringComparison.OrdinalIgnoreCase))
                { Ui.Error(this, "압축할 파일과 같은 이름으로는 만들 수 없습니다."); return; }

            string pw = null;
            if (_pw.Enabled && _pw.Text.Length > 0)
            {
                if (!_showPw.Checked && _pw.Text != _pw2.Text) { Ui.Error(this, "암호와 암호 확인이 다릅니다."); return; }
                pw = _pw.Text;
                if (!CompressOptions.PasswordOk(Fmt, pw)) { Ui.Error(this, CompressOptions.ZipPasswordRule); return; }
            }
            string split = _split.Enabled && _split.SelectedIndex != 0 ? ParseSplit(_split.Text) : null;
            if (split == "") { Ui.Error(this, "분할 크기를 알 수 없습니다. 예: 100MB, 2GB"); return; }

            if (File.Exists(path))
            {
                var a = MessageBox.Show(this, Path.GetFileName(path) + " 파일이 이미 있습니다.\n덮어쓸까요?", "SparkZip", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                if (a != DialogResult.Yes) return;
                try { File.Delete(path); } catch (Exception ex) { Ui.Error(this, "기존 파일을 지울 수 없습니다.\n" + ex.Message); return; }
            }

            Result = new CompressOptions
            {
                Format = Fmt,
                Level = Levels[Math.Max(0, _level.SelectedIndex)],
                Password = pw,
                EncryptNames = _encNames.Checked,
                VolumeSize = split,
                OutputPath = path,
            };
            Settings.DefaultFormat = Fmt;
            Settings.DefaultLevel = Result.Level;
            DialogResult = DialogResult.OK;
            Close();
        }
    }
}
