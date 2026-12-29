using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace SparkZip
{
    /// <summary>Shared look, icons and small dialogs.</summary>
    public static class Ui
    {
        public static readonly Color Accent = Color.FromArgb(255, 106, 0);
        public static readonly Color AccentDark = Color.FromArgb(214, 72, 0);
        public static readonly Color Muted = Color.FromArgb(110, 110, 120);
        public static readonly Color Surface = Color.FromArgb(248, 248, 250);

        static Font _font;
        public static Font Font
        {
            get
            {
                if (_font != null) return _font;
                try { _font = new Font(SystemFonts.MessageBoxFont.FontFamily, 9f); }
                catch { _font = SystemFonts.DefaultFont; }
                return _font;
            }
        }

        public static Font Bold(float size) { return new Font(Font.FontFamily, size, FontStyle.Bold); }
        public static Font Sized(float size) { return new Font(Font.FontFamily, size); }

        static Icon _icon;
        public static Icon AppIcon
        {
            get
            {
                if (_icon != null) return _icon;
                try
                {
                    using (var s = typeof(Ui).Assembly.GetManifestResourceStream("SparkZip.ico"))
                        _icon = s != null ? new Icon(s) : SystemIcons.Application;
                }
                catch { _icon = SystemIcons.Application; }
                return _icon;
            }
        }

        public static Bitmap AppBitmap(int size)
        {
            using (var i = new Icon(AppIcon, size, size)) return i.ToBitmap();
        }

        public static void Prepare(Form f)
        {
            f.Font = Font;
            f.Icon = AppIcon;
            f.AutoScaleMode = AutoScaleMode.Dpi;
            f.StartPosition = FormStartPosition.CenterScreen;
        }

        public static string Size(long bytes)
        {
            if (bytes < 1024) return bytes + " B";
            string[] u = { "KB", "MB", "GB", "TB" };
            double v = bytes;
            int i = -1;
            do { v /= 1024; i++; } while (v >= 1024 && i < u.Length - 1);
            return (v >= 100 ? v.ToString("0") : v >= 10 ? v.ToString("0.0") : v.ToString("0.00")) + " " + u[i];
        }

        public static void Error(IWin32Window owner, string text)
        {
            MessageBox.Show(owner, text, "SparkZip", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        /// <summary>An error message with a "오류 신고" button. <paramref name="context"/> says where the report was opened from.</summary>
        public static void ErrorWithReport(IWin32Window owner, string text, string context)
        {
            using (var f = MessageForm(text, SystemIcons.Warning.ToBitmap(), "SparkZip", owner == null, context)) f.ShowDialog(owner);
        }

        /// <summary>Height a wrapped text needs. Fonts grow with display scaling and these windows' pixel sizes do not, so measure.</summary>
        public static int TextHeight(string text, Font font, int width)
        {
            return TextRenderer.MeasureText(text, font, new Size(width - 8, 0), TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl).Height + 6;
        }

        /// <summary>Message window with "오류 신고" and "확인", sized to its text.</summary>
        public static Form MessageForm(string text, Image image, string title, bool noOwner, string context)
        {
            var f = new Form();
            Prepare(f);
            f.Text = title;
            f.FormBorderStyle = FormBorderStyle.FixedDialog;
            f.MaximizeBox = f.MinimizeBox = false;
            f.ShowInTaskbar = noOwner;
            f.StartPosition = noOwner ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent;
            f.BackColor = Color.White;
            var pic = new PictureBox { Image = image, SizeMode = PictureBoxSizeMode.Zoom, Location = new Point(18, 18), Size = new Size(32, 32) };
            int h = Math.Max(32, Math.Min(420, TextHeight(text, Font, 356)));
            var lbl = new Label { Text = text, Location = new Point(64, 18), Size = new Size(356, h), UseMnemonic = false };
            f.ClientSize = new Size(440, h + 78);
            var ok = MakeButton("확인", true); ok.Location = new Point(334, h + 34); ok.DialogResult = DialogResult.OK;
            var rep = MakeButton("오류 신고"); rep.Location = new Point(18, h + 34);
            rep.Click += (s, e) => { ReportForm.Open(f, context); };
            f.Controls.AddRange(new Control[] { pic, lbl, ok, rep });
            f.AcceptButton = ok; f.CancelButton = ok;
            f.Shown += (s, e) => { f.Activate(); ok.Focus(); };
            return f;
        }

        public static Button MakeButton(string text, bool primary = false)
        {
            var b = new Button
            {
                Text = text,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                MinimumSize = new Size(88, 30),
                Padding = new Padding(10, 2, 10, 2),
                FlatStyle = FlatStyle.Flat,
                UseVisualStyleBackColor = false,
                Cursor = Cursors.Hand,
            };
            if (primary)
            {
                b.BackColor = Accent; b.ForeColor = Color.White;
                b.FlatAppearance.BorderColor = AccentDark;
                b.FlatAppearance.MouseOverBackColor = AccentDark;
            }
            else
            {
                b.BackColor = Color.White;
                b.FlatAppearance.BorderColor = Color.FromArgb(200, 200, 206);
                b.FlatAppearance.MouseOverBackColor = Color.FromArgb(240, 240, 244);
            }
            return b;
        }

        /// <summary>Asks for an archive password. Returns null when cancelled.</summary>
        public static string AskPassword(IWin32Window owner, string archive, bool retry)
        {
            using (var f = new Form())
            {
                Prepare(f);
                f.Text = "암호 입력";
                f.FormBorderStyle = FormBorderStyle.FixedDialog;
                f.MaximizeBox = f.MinimizeBox = false;
                f.ShowInTaskbar = owner == null;
                f.TopMost = owner == null;
                f.ClientSize = new Size(380, 150);
                f.StartPosition = owner == null ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent;
                var lbl = new Label
                {
                    Text = (retry ? "암호가 맞지 않습니다. 다시 입력하세요.\n" : "이 압축 파일은 암호로 보호되어 있습니다.\n") + Path.GetFileName(archive),
                    AutoSize = false, Location = new Point(16, 14), Size = new Size(348, 40),
                    ForeColor = retry ? Color.Firebrick : SystemColors.ControlText,
                    AutoEllipsis = true,
                };
                var tb = new TextBox { Location = new Point(16, 60), Width = 348, UseSystemPasswordChar = true };
                var show = new CheckBox { Text = "암호 표시", Location = new Point(16, 90), AutoSize = true };
                show.CheckedChanged += (s, e) => tb.UseSystemPasswordChar = !show.Checked;
                var ok = MakeButton("확인", true); ok.DialogResult = DialogResult.OK;
                var cancel = MakeButton("취소"); cancel.DialogResult = DialogResult.Cancel;
                ok.Location = new Point(180, 108); cancel.Location = new Point(276, 108);
                f.Controls.AddRange(new Control[] { lbl, tb, show, ok, cancel });
                f.AcceptButton = ok; f.CancelButton = cancel;
                f.Shown += (s, e) => { f.Activate(); tb.Focus(); };
                return f.ShowDialog(owner) == DialogResult.OK ? tb.Text : null;
            }
        }

        public static string PickFolder(IWin32Window owner, string title, string start)
        {
            using (var d = new FolderBrowserDialog { Description = title, ShowNewFolderButton = true })
            {
                if (!string.IsNullOrEmpty(start) && Directory.Exists(start)) d.SelectedPath = start;
                return d.ShowDialog(owner) == DialogResult.OK ? d.SelectedPath : null;
            }
        }

        public static void RevealInExplorer(string path)
        {
            try
            {
                if (File.Exists(path) || Directory.Exists(path))
                    System.Diagnostics.Process.Start("explorer.exe", "/select,\"" + path + "\"");
            }
            catch { }
        }

        public static void OpenFolder(string dir)
        {
            try { System.Diagnostics.Process.Start("explorer.exe", "\"" + dir + "\""); } catch { }
        }

        // ---- System file-type icons for the archive browser ----

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct SHFILEINFO
        {
            public IntPtr hIcon; public int iIcon; public uint dwAttributes;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] public string szTypeName;
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr SHGetFileInfo(string pszPath, uint attr, ref SHFILEINFO psfi, uint cb, uint flags);

        [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);

        const uint SHGFI_ICON = 0x100, SHGFI_SMALLICON = 0x1, SHGFI_USEFILEATTRIBUTES = 0x10, SHGFI_TYPENAME = 0x400;

        static readonly Dictionary<string, string> TypeNames = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        /// <summary>Adds the shell icon for a file type to the list (keyed by extension) and returns the key.</summary>
        public static string IconKey(ImageList list, string name, bool isDir)
        {
            string key = isDir ? ":dir" : (Path.GetExtension(name).ToLowerInvariant());
            if (key.Length == 0) key = ":file";
            if (list.Images.ContainsKey(key)) return key;
            try
            {
                var info = new SHFILEINFO();
                uint attr = isDir ? 0x10u : 0x80u;
                SHGetFileInfo(isDir ? "folder" : ("file" + key.TrimStart(':')), attr, ref info, (uint)Marshal.SizeOf(info),
                    SHGFI_ICON | SHGFI_SMALLICON | SHGFI_USEFILEATTRIBUTES | SHGFI_TYPENAME);
                if (info.hIcon != IntPtr.Zero)
                {
                    using (var ic = Icon.FromHandle(info.hIcon)) list.Images.Add(key, (Icon)ic.Clone());
                    DestroyIcon(info.hIcon);
                }
                TypeNames[key] = info.szTypeName;
            }
            catch { }
            if (!list.Images.ContainsKey(key)) list.Images.Add(key, SystemIcons.WinLogo.ToBitmap());
            return key;
        }

        public static string TypeName(string key)
        {
            string s;
            return TypeNames.TryGetValue(key, out s) && !string.IsNullOrEmpty(s) ? s : (key == ":dir" ? "파일 폴더" : key.TrimStart('.', ':').ToUpperInvariant() + " 파일");
        }
    }
}
