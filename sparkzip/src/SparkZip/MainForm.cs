using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;

namespace SparkZip
{
    /// <summary>Archive browser / home window.</summary>
    public sealed class MainForm : Form
    {
        sealed class Node
        {
            public string Name, Path, Filter;
            public bool IsDir, Encrypted;
            public long Size, Packed;
            public DateTime? Modified;
            public Node Parent;
            public readonly Dictionary<string, Node> Kids = new Dictionary<string, Node>(StringComparer.OrdinalIgnoreCase);
            public void Sum()
            {
                if (!IsDir) return;
                Size = 0; Packed = 0;
                foreach (var k in Kids.Values) { k.Sum(); Size += k.Size; Packed += k.Packed; }
            }
        }

        readonly ToolStrip _tools;
        readonly ToolStripButton _bNew, _bOpen, _bTest, _bAdd, _bDelete, _bSettings, _bAbout, _bUpdate;
        public bool JustUpdated;
        readonly ToolStripSplitButton _bExtract;
        readonly Panel _pathBar, _empty;
        readonly Button _up;
        readonly Label _crumb;
        readonly ListView _list;
        readonly ImageList _icons = new ImageList { ColorDepth = ColorDepth.Depth32Bit, ImageSize = new Size(16, 16) };
        readonly StatusStrip _status;
        readonly ToolStripStatusLabel _sLeft, _sRight, _sUpdate;
        UpdateInfo _pending;
        readonly string _exe;

        string _archive, _password, _type;
        Node _root, _cur;
        bool _compound;
        string _tempDir;
        int _sortCol;
        bool _sortDesc;

        public MainForm(string exe, string archive)
        {
            _exe = exe;
            Ui.Prepare(this);
            Text = "SparkZip";
            ClientSize = new Size(860, 540);
            MinimumSize = new Size(560, 360);
            BackColor = Color.White;
            AllowDrop = true;
            KeyPreview = true;

            _tools = new ToolStrip
            {
                GripStyle = ToolStripGripStyle.Hidden, ImageScalingSize = new Size(24, 24), Padding = new Padding(8, 4, 8, 4),
                BackColor = Color.White, RenderMode = ToolStripRenderMode.System, AutoSize = true,
            };
            Func<string, char, Color, ToolStripButton> B = (t, g, c) => new ToolStripButton(t, Glyph(g, c)) { TextImageRelation = TextImageRelation.ImageAboveText, AutoSize = true, Padding = new Padding(6, 0, 6, 0) };
            _bNew = B("새로 압축", '\uE710', Ui.Accent);
            _bOpen = B("열기", '\uE838', Color.FromArgb(0, 120, 212));
            _bExtract = new ToolStripSplitButton("풀기", Glyph('\uE896', Color.FromArgb(16, 137, 62))) { TextImageRelation = TextImageRelation.ImageAboveText, Padding = new Padding(6, 0, 6, 0) };
            _bExtract.DropDownItems.Add("여기에 풀기 (스마트)", null, (s, e) => ExtractAll(ExtractMode.Smart));
            _bExtract.DropDownItems.Add("압축 파일 이름의 폴더에 풀기", null, (s, e) => ExtractAll(ExtractMode.OwnFolder));
            _bExtract.DropDownItems.Add("다른 위치에 풀기...", null, (s, e) => ExtractAll(ExtractMode.Into));
            _bExtract.DropDownItems.Add(new ToolStripSeparator());
            _bExtract.DropDownItems.Add("선택한 항목만 풀기...", null, (s, e) => ExtractSelected());
            _bTest = B("검사", '\uE73E', Color.FromArgb(0, 153, 188));
            _bAdd = B("추가", '\uE8F4', Color.FromArgb(135, 100, 184));
            _bDelete = B("삭제", '\uE74D', Color.FromArgb(196, 43, 28));
            _bSettings = B("설정", '\uE713', Color.FromArgb(96, 96, 104));
            _bAbout = B("정보", '\uE946', Color.FromArgb(96, 96, 104));
            _bUpdate = B("업데이트", '\uE895', Color.FromArgb(0, 120, 212));
            _bSettings.Alignment = _bAbout.Alignment = _bUpdate.Alignment = ToolStripItemAlignment.Right;
            _tools.Items.AddRange(new ToolStripItem[] { _bNew, _bOpen, new ToolStripSeparator(), _bExtract, _bTest, new ToolStripSeparator(), _bAdd, _bDelete, _bAbout, _bSettings, _bUpdate });
            _bUpdate.Click += (s, e) => ShowUpdate(null);
            _bNew.Click += (s, e) => NewArchive();
            _bOpen.Click += (s, e) => OpenDialog();
            _bExtract.ButtonClick += (s, e) => ExtractAll(ExtractMode.Smart);
            _bTest.Click += (s, e) => TestArchive();
            _bAdd.Click += (s, e) => AddFiles(null);
            _bDelete.Click += (s, e) => DeleteSelected();
            _bSettings.Click += (s, e) => { using (var f = new SettingsForm(_exe)) f.ShowDialog(this); };
            _bAbout.Click += (s, e) => About();

            _pathBar = new Panel { Dock = DockStyle.Top, Height = 34, BackColor = Ui.Surface, Padding = new Padding(8, 4, 8, 4) };
            _up = new Button { Text = "\uE74A", Font = new Font("Segoe MDL2 Assets", 9f), Dock = DockStyle.Left, Width = 32, FlatStyle = FlatStyle.Flat };
            _up.FlatAppearance.BorderSize = 0;
            _up.Click += (s, e) => GoUp();
            _crumb = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true, Padding = new Padding(6, 0, 0, 0) };
            _pathBar.Controls.AddRange(new Control[] { _crumb, _up });

            _list = new ListView
            {
                Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, HideSelection = false,
                BorderStyle = BorderStyle.None, SmallImageList = _icons, AllowColumnReorder = false,
            };
            _list.Columns.Add("이름", 330);
            _list.Columns.Add("크기", 100, HorizontalAlignment.Right);
            _list.Columns.Add("압축 크기", 100, HorizontalAlignment.Right);
            _list.Columns.Add("종류", 140);
            _list.Columns.Add("수정한 날짜", 150);
            _list.DoubleClick += (s, e) => OpenSelected();
            _list.KeyDown += ListKeyDown;
            _list.ColumnClick += (s, e) => { if (_sortCol == e.Column) _sortDesc = !_sortDesc; else { _sortCol = e.Column; _sortDesc = false; } ShowFolder(_cur); };
            _list.ItemDrag += (s, e) => DragOut();
            _list.SelectedIndexChanged += (s, e) => UpdateStatus();
            var menu = new ContextMenuStrip();
            menu.Items.Add("열기", null, (s, e) => OpenSelected());
            menu.Items.Add("선택한 항목 풀기...", null, (s, e) => ExtractSelected());
            menu.Items.Add("삭제", null, (s, e) => DeleteSelected());
            _list.ContextMenuStrip = menu;

            _empty = BuildEmpty();

            _status = new StatusStrip { SizingGrip = true, BackColor = Ui.Surface };
            _sLeft = new ToolStripStatusLabel { Spring = true, TextAlign = ContentAlignment.MiddleLeft };
            _sRight = new ToolStripStatusLabel();
            _sUpdate = new ToolStripStatusLabel { IsLink = true, Visible = false, LinkColor = Ui.Accent, ActiveLinkColor = Ui.AccentDark };
            _sUpdate.Click += (s, e) => ShowUpdate(_pending);
            _status.Items.AddRange(new ToolStripItem[] { _sLeft, _sUpdate, _sRight });

            Controls.Add(_list);
            Controls.Add(_empty);
            Controls.Add(_pathBar);
            Controls.Add(_tools);
            Controls.Add(_status);

            DragEnter += (s, e) => e.Effect = e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
            DragDrop += (s, e) => OnDropFiles((string[])e.Data.GetData(DataFormats.FileDrop));
            _list.AllowDrop = true;
            _list.DragEnter += (s, e) => e.Effect = e.Data.GetDataPresent(DataFormats.FileDrop) && !_dragging ? DragDropEffects.Copy : DragDropEffects.None;
            _list.DragDrop += (s, e) => OnDropFiles((string[])e.Data.GetData(DataFormats.FileDrop));
            FormClosed += (s, e) => { if (_tempDir != null) Engine.TryDelete(_tempDir); };

            SetArchiveState(false);
            if (!string.IsNullOrEmpty(archive)) Shown += (s, e) => OpenArchive(archive);
            Shown += (s, e) =>
            {
                if (JustUpdated)
                    MessageBox.Show(this, "SparkZip " + Updater.CurrentText + "(으)로 업데이트했습니다.", "SparkZip", MessageBoxButtons.OK, MessageBoxIcon.Information);
                else
                    UpdateForm.CheckQuietly(this, info =>
                    {
                        _pending = info;
                        _sUpdate.Text = "새 버전 " + info.Version.ToString(3) + " 업데이트";
                        _sUpdate.Visible = true;
                        _bUpdate.Text = "업데이트 (새 버전)";
                        // Asked once a day per version, and never on top of another window of ours.
                        if (CanFocus && !_dragging && UpdateForm.ShouldAsk(info)) ShowUpdate(info, true);
                    });
            };
        }

        Panel BuildEmpty()
        {
            var p = new Panel { Dock = DockStyle.Fill, BackColor = Color.White };
            var inner = new Panel { Size = new Size(440, 260), Anchor = AnchorStyles.None };
            var logo = new PictureBox { Image = Ui.AppBitmap(64), SizeMode = PictureBoxSizeMode.Zoom, Size = new Size(64, 64), Location = new Point(188, 0) };
            var t1 = new Label { Text = "SparkZip", Font = Ui.Bold(16f), AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Location = new Point(0, 72), Size = new Size(440, 34) };
            var t2 = new Label
            {
                Text = "압축 파일을 여기로 끌어다 놓으면 열고,\n다른 파일이나 폴더를 놓으면 압축합니다.",
                ForeColor = Ui.Muted, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Location = new Point(0, 110), Size = new Size(440, 44)
            };
            var b1 = Ui.MakeButton("압축 파일 열기", true); b1.Location = new Point(96, 176); b1.MinimumSize = new Size(120, 34);
            var b2 = Ui.MakeButton("새로 압축하기"); b2.Location = new Point(232, 176); b2.MinimumSize = new Size(120, 34);
            b1.Click += (s, e) => OpenDialog();
            b2.Click += (s, e) => NewArchive();
            var t3 = new Label { Text = "탐색기에서 마우스 오른쪽 버튼 → SparkZip 메뉴로도 바로 쓸 수 있어요.", ForeColor = Ui.Muted, AutoSize = false, TextAlign = ContentAlignment.MiddleCenter, Location = new Point(0, 226), Size = new Size(440, 24) };
            inner.Controls.AddRange(new Control[] { logo, t1, t2, b1, b2, t3 });
            p.Controls.Add(inner);
            p.Resize += (s, e) => inner.Location = new Point(Math.Max(0, (p.Width - inner.Width) / 2), Math.Max(0, (p.Height - inner.Height) / 2 - 10));
            p.AllowDrop = true;
            p.DragEnter += (s, e) => e.Effect = e.Data.GetDataPresent(DataFormats.FileDrop) ? DragDropEffects.Copy : DragDropEffects.None;
            p.DragDrop += (s, e) => OnDropFiles((string[])e.Data.GetData(DataFormats.FileDrop));
            return p;
        }

        /// <summary>Toolbar icon drawn from the Windows icon font (Segoe Fluent Icons / Segoe MDL2 Assets).</summary>
        static Bitmap Glyph(char g, Color c)
        {
            var bmp = new Bitmap(24, 24);
            using (var gr = Graphics.FromImage(bmp))
            {
                gr.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                string family = "Segoe Fluent Icons";
                using (var test = new Font(family, 12f)) if (test.Name != family) family = "Segoe MDL2 Assets";
                using (var f = new Font(family, 13f))
                using (var b = new SolidBrush(c))
                {
                    var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
                    gr.DrawString(g.ToString(), f, b, new RectangleF(0, 0, 24, 24), sf);
                }
            }
            return bmp;
        }

        void SetArchiveState(bool open)
        {
            _empty.Visible = !open;
            _list.Visible = _pathBar.Visible = open;
            _bExtract.Enabled = _bTest.Enabled = open;
            bool editable = open && !_compound && (_type == "zip" || _type == "7z" || _type == "tar");
            _bAdd.Enabled = _bDelete.Enabled = editable;
            Text = open ? Path.GetFileName(_archive) + " - SparkZip" : "SparkZip";
            if (!open) { _sLeft.Text = "준비"; _sRight.Text = ""; }
        }

        // ---------------- opening ----------------

        void OpenDialog()
        {
            using (var d = new OpenFileDialog())
            {
                d.Title = "압축 파일 열기";
                d.Filter = "압축 파일|" + string.Join(";", ArchiveNames.ExtractExtensions.Select(x => "*." + x)) + ";*.r00;*.z01|모든 파일|*.*";
                if (d.ShowDialog(this) == DialogResult.OK) OpenArchive(d.FileName);
            }
        }

        public void OpenArchive(string path)
        {
            path = Path.GetFullPath(path);
            Cursor = Cursors.WaitCursor;
            ListResult r;
            string pw = null;
            bool compound = ArchiveNames.IsCompoundTar(path);
            Recent.Add("압축 파일 열기");
            var log = OpLog.Start("open", path);
            OpLog.Current = log;
            try
            {
                r = compound ? SevenZip.ListCompound(path) : SevenZip.List(path, null);
                bool retry = false;
                while (r.HeadersEncrypted)
                {
                    Cursor = Cursors.Default;
                    pw = Ui.AskPassword(this, path, retry);
                    if (pw == null) { log.Success(); return; } // cancelled by the user: nothing to report
                    Cursor = Cursors.WaitCursor;
                    r = SevenZip.List(path, pw);
                    retry = true;
                }
            }
            catch (Exception ex) { OpLog.Current = null; log.Fail(ex.GetType().Name + ": " + ex.Message, ex.ToString(), "crash"); throw; }
            finally { Cursor = Cursors.Default; OpLog.Current = null; }
            if (!r.Ok || (r.Entries.Count == 0 && r.ExitCode != 0))
            {
                log.Fail("압축 파일을 열 수 없음 (" + Privacy.Ext(path) + ")", Privacy.EngineText(r.Error));
                Ui.ErrorWithReport(this, Path.GetFileName(path) + "\n\n압축 파일을 열 수 없습니다. 지원하지 않는 형식이거나 손상된 파일입니다.", "압축 파일 열기 오류 창");
                return;
            }
            log.Success();
            _archive = path; _password = pw; _compound = compound;
            _type = (r.Type ?? "").ToLowerInvariant();
            BuildTree(r.Entries);
            SetArchiveState(true);
            _sRight.Text = (compound ? "TAR." + Path.GetExtension(path).TrimStart('.').ToUpperInvariant() : (r.Type ?? "")) + (r.NeedsPassword ? "  ·  암호 걸림" : "");
            ShowFolder(_root);
        }

        void BuildTree(List<ArchiveEntry> entries)
        {
            _root = new Node { Name = "", Path = "", IsDir = true, Filter = "" };
            foreach (var e in entries)
            {
                string prefix = e.Raw != null && e.Raw.Length >= e.Path.Length ? e.Raw.Substring(0, e.Raw.Length - e.Path.Length) : "";
                var parts = e.Path.Split('\\');
                var cur = _root;
                for (int i = 0; i < parts.Length; i++)
                {
                    bool last = i == parts.Length - 1;
                    Node n;
                    if (!cur.Kids.TryGetValue(parts[i], out n))
                    {
                        string p = string.Join("\\", parts, 0, i + 1);
                        n = new Node { Name = parts[i], Path = p, IsDir = !last || e.IsDir, Parent = cur, Filter = prefix + p };
                        cur.Kids[parts[i]] = n;
                    }
                    if (last)
                    {
                        n.IsDir = n.IsDir || e.IsDir;
                        n.Filter = e.Raw ?? n.Filter;
                        if (!n.IsDir) { n.Size = e.Size; n.Packed = e.PackedSize; n.Encrypted = e.Encrypted; }
                        n.Modified = e.Modified;
                    }
                    cur = n;
                }
            }
            _root.Sum();
        }

        void ShowFolder(Node folder)
        {
            if (folder == null) return;
            _cur = folder;
            _list.BeginUpdate();
            _list.Items.Clear();
            IEnumerable<Node> kids = folder.Kids.Values;
            Func<Node, IComparable> key;
            switch (_sortCol)
            {
                case 1: key = n => n.Size; break;
                case 2: key = n => n.Packed; break;
                case 3: key = n => Path.GetExtension(n.Name); break;
                case 4: key = n => n.Modified ?? DateTime.MinValue; break;
                default: key = n => n.Name; break;
            }
            var ordered = kids.OrderByDescending(n => n.IsDir);
            ordered = _sortDesc ? ordered.ThenByDescending(key) : ordered.ThenBy(key);
            foreach (var n in ordered)
            {
                string ik = Ui.IconKey(_icons, n.Name, n.IsDir);
                var it = new ListViewItem(n.Name + (n.Encrypted ? "  (암호)" : ""), ik) { Tag = n };
                it.SubItems.Add(n.IsDir && n.Size == 0 ? "" : Ui.Size(n.Size));
                it.SubItems.Add(n.IsDir && n.Packed == 0 ? "" : Ui.Size(n.Packed));
                it.SubItems.Add(Ui.TypeName(ik));
                it.SubItems.Add(n.Modified.HasValue ? n.Modified.Value.ToString("yyyy-MM-dd HH:mm") : "");
                _list.Items.Add(it);
            }
            _list.EndUpdate();
            _up.Enabled = folder.Parent != null;
            _crumb.Text = Path.GetFileName(_archive) + (folder.Path.Length > 0 ? "  ›  " + folder.Path.Replace("\\", "  ›  ") : "");
            UpdateStatus();
        }

        void UpdateStatus()
        {
            if (_root == null) return;
            int files = 0, dirs = 0;
            Count(_root, ref files, ref dirs);
            string ratio = _root.Size > 0 && _root.Packed > 0 ? "  (" + (int)Math.Round(100.0 * _root.Packed / _root.Size) + "%)" : "";
            string sel = _list.SelectedItems.Count > 0 ? "선택 " + _list.SelectedItems.Count + "개  ·  " : "";
            _sLeft.Text = sel + "파일 " + files + "개, 폴더 " + dirs + "개  ·  원본 " + Ui.Size(_root.Size) + (_root.Packed > 0 ? "  →  압축 " + Ui.Size(_root.Packed) + ratio : "");
        }

        static void Count(Node n, ref int files, ref int dirs)
        {
            foreach (var k in n.Kids.Values)
            {
                if (k.IsDir) { dirs++; Count(k, ref files, ref dirs); } else files++;
            }
        }

        void GoUp() { if (_cur != null && _cur.Parent != null) ShowFolder(_cur.Parent); }

        void ListKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.Enter) { OpenSelected(); e.Handled = true; }
            else if (e.KeyCode == Keys.Back) { GoUp(); e.Handled = true; }
            else if (e.KeyCode == Keys.Delete) { DeleteSelected(); e.Handled = true; }
            else if (e.Control && e.KeyCode == Keys.A) { foreach (ListViewItem i in _list.Items) i.Selected = true; e.Handled = true; }
        }

        List<Node> Selected() { return _list.SelectedItems.Cast<ListViewItem>().Select(i => (Node)i.Tag).ToList(); }

        // ---------------- actions ----------------

        string TempDir()
        {
            if (_tempDir == null) _tempDir = Path.Combine(Path.GetTempPath(), "SparkZip-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(_tempDir);
            return _tempDir;
        }

        bool RunJobs(List<Job> jobs)
        {
            using (var f = new ProgressForm(jobs)) { f.StartPosition = FormStartPosition.CenterParent; f.ShowDialog(this); return !f.AnyFailed; }
        }

        /// <summary>Extracts nodes to a fresh temp folder; returns their paths on disk.</summary>
        List<string> ExtractToTemp(List<Node> nodes)
        {
            string dir = Path.Combine(TempDir(), Guid.NewGuid().ToString("N").Substring(0, 6));
            var job = new ExtractJob(_archive, ExtractMode.Into, dir) { OnlyPaths = nodes.Select(n => n.Filter).ToList(), Password = _password, Overwrite = OverwriteMode.Overwrite };
            var ctx = new JobContext { Token = System.Threading.CancellationToken.None, Progress = (p, f) => { }, AskPassword = (a, r) => Ui.AskPassword(this, a, r) };
            Cursor = Cursors.WaitCursor;
            RunResult res;
            Recent.Add("항목 꺼내기");
            var log = OpLog.Start("peek", _archive);
            OpLog.Current = log;
            try { res = job.Execute(ctx); }
            catch (Exception ex) { OpLog.Current = null; log.Fail(ex.GetType().Name + ": " + ex.Message, ex.ToString(), "crash"); throw; }
            finally { Cursor = Cursors.Default; OpLog.Current = null; }
            if (res.Ok || res.Cancelled || res.WrongPassword) log.Success(); else log.Fail("항목 꺼내기 실패", Privacy.EngineText(res.Error));
            if (!res.Ok) { if (!res.Cancelled) Ui.ErrorWithReport(this, "꺼내지 못했습니다.\n" + res.Error, "항목 꺼내기 오류 창"); return null; }
            if (job.Password != null) _password = job.Password;
            return nodes.Select(n => Path.Combine(dir, n.Path)).Where(p => File.Exists(p) || Directory.Exists(p)).ToList();
        }

        void OpenSelected()
        {
            var sel = Selected();
            if (sel.Count != 1) return;
            var n = sel[0];
            if (n.IsDir) { ShowFolder(n); return; }
            var files = ExtractToTemp(sel);
            if (files == null || files.Count == 0) return;
            if (ArchiveNames.IsArchive(files[0]))
            {
                var child = new MainForm(_exe, files[0]);
                child.Show();
                return;
            }
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(files[0]) { UseShellExecute = true }); }
            catch (Exception ex) { Ui.Error(this, ex.Message); }
        }

        bool _dragging;
        void DragOut()
        {
            var sel = Selected();
            if (sel.Count == 0) return;
            var files = ExtractToTemp(sel);
            if (files == null || files.Count == 0) return;
            var data = new DataObject();
            var sc = new StringCollection();
            sc.AddRange(files.ToArray());
            data.SetFileDropList(sc);
            _dragging = true;
            try { _list.DoDragDrop(data, DragDropEffects.Copy | DragDropEffects.Move); }
            finally { _dragging = false; }
        }

        void ExtractAll(ExtractMode mode)
        {
            if (_archive == null) return;
            ExtractJob job;
            if (mode == ExtractMode.Into)
            {
                string dest = Ui.PickFolder(this, "압축을 풀 위치를 고르세요", Path.GetDirectoryName(_archive));
                if (dest == null) return;
                job = new ExtractJob(_archive, ExtractMode.Into, dest) { Overwrite = Settings.Overwrite };
            }
            else job = new ExtractJob(_archive, mode);
            job.Password = _password;
            RunJobs(new List<Job> { job });
            if (job.ResultPath != null && !Settings.OpenFolderAfterExtract) Ui.RevealInExplorer(job.ResultPath);
        }

        void ExtractSelected()
        {
            var sel = Selected();
            if (sel.Count == 0) { ExtractAll(ExtractMode.Into); return; }
            string dest = Ui.PickFolder(this, "선택한 항목을 풀 위치를 고르세요", Path.GetDirectoryName(_archive));
            if (dest == null) return;
            var job = new ExtractJob(_archive, ExtractMode.Into, dest)
            {
                OnlyPaths = sel.Select(n => n.Filter).ToList(), Password = _password, Overwrite = Settings.Overwrite,
            };
            RunJobs(new List<Job> { job });
            if (!Settings.OpenFolderAfterExtract) Ui.OpenFolder(dest);
        }

        void TestArchive()
        {
            if (_archive == null) return;
            var args = new List<string> { "t", "-p" + (_password ?? SevenZip.NoPassword), "--", _archive };
            if (_compound) args = new List<string> { "t", "--", _archive };
            var job = new RawJob("압축 파일 검사 중", Path.GetFileName(_archive), args, Path.GetDirectoryName(_archive), true);
            bool ok = RunJobs(new List<Job> { job });
            if (ok) MessageBox.Show(this, "문제가 없습니다. 모든 파일을 정상적으로 풀 수 있습니다.", "압축 파일 검사", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        void AddFiles(string[] paths)
        {
            if (_archive == null || !_bAdd.Enabled) return;
            if (paths == null)
            {
                using (var d = new OpenFileDialog { Multiselect = true, Title = "압축 파일에 추가할 파일" })
                {
                    if (d.ShowDialog(this) != DialogResult.OK) return;
                    paths = d.FileNames;
                }
            }
            if (paths.Length == 0) return;
            string parent = Path.GetDirectoryName(Path.GetFullPath(paths[0].TrimEnd('\\')));
            var args = new List<string> { "a" };
            if (_password != null) { args.Add("-p" + _password); if (_type == "7z") args.Add("-mhe=on"); }
            args.Add("--"); args.Add(_archive);
            foreach (var p in paths)
            {
                string full = Path.GetFullPath(p.TrimEnd('\\'));
                args.Add(string.Equals(Path.GetDirectoryName(full), parent, StringComparison.OrdinalIgnoreCase) ? Path.GetFileName(full) : full);
            }
            // Added at the archive root.
            RunJobs(new List<Job> { new RawJob("파일 추가하는 중", Path.GetFileName(_archive), args, parent) });
            OpenArchive(_archive);
        }

        void DeleteSelected()
        {
            var sel = Selected();
            if (sel.Count == 0 || !_bDelete.Enabled) return;
            var a = MessageBox.Show(this, "선택한 " + sel.Count + "개 항목을 압축 파일에서 지울까요?\n되돌릴 수 없습니다.", "SparkZip", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
            if (a != DialogResult.Yes) return;
            var args = new List<string> { "d" };
            if (_password != null) args.Add("-p" + _password);
            args.Add("--"); args.Add(_archive);
            args.AddRange(sel.Select(n => n.Filter));
            string back = _cur != null ? _cur.Path : "";
            RunJobs(new List<Job> { new RawJob("항목 삭제하는 중", Path.GetFileName(_archive), args, Path.GetDirectoryName(_archive)) });
            OpenArchive(_archive);
            NavigateTo(back);
        }

        void NavigateTo(string path)
        {
            if (_root == null || string.IsNullOrEmpty(path)) return;
            var cur = _root;
            foreach (var part in path.Split('\\'))
            {
                Node n;
                if (!cur.Kids.TryGetValue(part, out n) || !n.IsDir) break;
                cur = n;
            }
            ShowFolder(cur);
        }

        void NewArchive()
        {
            using (var d = new OpenFileDialog { Multiselect = true, Title = "압축할 파일 고르기 (폴더는 끌어다 놓으세요)" })
            {
                if (d.ShowDialog(this) != DialogResult.OK) return;
                CompressWithDialog(d.FileNames.ToList());
            }
        }

        void CompressWithDialog(List<string> inputs)
        {
            using (var dlg = new CompressDialog(inputs))
            {
                dlg.StartPosition = FormStartPosition.CenterParent;
                if (dlg.ShowDialog(this) != DialogResult.OK) return;
                var job = new CompressJob(inputs, dlg.Result);
                if (RunJobs(new List<Job> { job }) && File.Exists(dlg.Result.OutputPath)) OpenArchive(dlg.Result.OutputPath);
            }
        }

        void OnDropFiles(string[] files)
        {
            if (files == null || files.Length == 0 || _dragging) return;
            if (files.Length == 1 && File.Exists(files[0]) && ArchiveNames.IsArchive(files[0])) { OpenArchive(files[0]); return; }
            if (_archive != null && _bAdd.Enabled)
            {
                var a = MessageBox.Show(this, "지금 열린 압축 파일에 추가할까요?\n\n[예] 이 압축 파일에 추가   [아니요] 새 압축 파일 만들기",
                    "SparkZip", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
                if (a == DialogResult.Cancel) return;
                if (a == DialogResult.Yes) { AddFiles(files); return; }
            }
            CompressWithDialog(files.ToList());
        }

        void ShowUpdate(UpdateInfo known, bool byItself = false)
        {
            using (var f = new UpdateForm(known) { ByItself = byItself }) { f.StartPosition = FormStartPosition.CenterParent; f.ShowDialog(this); }
        }

        void About()
        {
            string ver = typeof(MainForm).Assembly.GetName().Version.ToString(3);
            using (var f = Ui.MessageForm(
                "SparkZip " + ver + "\n가볍고 빠른 Windows 압축 프로그램\n\n" +
                "압축: ZIP, 7Z, TAR, TAR.GZ, TAR.BZ2, TAR.XZ\n" +
                "풀기: 7Z, ZIP, RAR, TAR, GZ, BZ2, XZ, ZST, ISO, CAB, ARJ, LZH, CPIO, RPM, DEB, WIM, DMG, VHD 등\n\n" +
                "압축 엔진: 7-Zip (Igor Pavlov, GNU LGPL + unRAR 제한)\n7-Zip 소스: https://www.7-zip.org",
                Ui.AppBitmap(32), "SparkZip 정보", false, null)) f.ShowDialog(this);
        }
    }
}
