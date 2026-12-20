using System;
using System.Drawing;
using System.Windows.Forms;

namespace SparkZip
{
    public sealed class SettingsForm : Form
    {
        readonly CheckBox _menu, _classic, _openX, _openA, _close, _autoUpd, _report;
        readonly TextBox _portal, _reportUrl;
        readonly ComboBox _overwrite, _format, _level;
        readonly string _exe;

        public SettingsForm(string exe)
        {
            _exe = exe;
            Ui.Prepare(this);
            Text = "설정 - SparkZip";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = false;
            BackColor = Color.White;
            ClientSize = new Size(480, 634);

            int y = 16;
            Func<string, GroupBox> G = (t) => new GroupBox { Text = t, Location = new Point(16, y), Width = 448 };

            var g1 = G("탐색기 우클릭 메뉴");
            _menu = new CheckBox { Text = "우클릭 메뉴에 'SparkZip 압축하기 / 압축 풀기' 표시", Location = new Point(14, 26), AutoSize = true };
            _classic = new CheckBox { Text = "Windows 11: '더 많은 옵션 표시' 없이 바로 보이게 (전체 메뉴 사용)", Location = new Point(14, 52), AutoSize = true };
            var note = new Label
            {
                Text = ShellIntegration.IsWindows11
                    ? "켜지 않으면 '더 많은 옵션 표시'(Shift+F10) 안에 나타납니다.\n바꾸면 탐색기가 한 번 다시 시작됩니다."
                    : "메뉴는 현재 사용자에게만 등록되며 관리자 권한이 필요 없습니다.",
                ForeColor = Ui.Muted, Location = new Point(32, 76), Size = new Size(400, 34)
            };
            _classic.Visible = ShellIntegration.IsWindows11;
            g1.Height = 118;
            g1.Controls.AddRange(new Control[] { _menu, _classic, note });
            y += g1.Height + 10;

            var g2 = G("압축 풀기");
            g2.Controls.Add(new Label { Text = "같은 이름이 있을 때", Location = new Point(14, 30), AutoSize = true });
            _overwrite = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Location = new Point(160, 26), Width = 200 };
            _overwrite.Items.AddRange(new object[] { "이름을 바꿔서 풀기", "덮어쓰기", "건너뛰기" });
            _openX = new CheckBox { Text = "다 풀고 나면 폴더 열기", Location = new Point(14, 58), AutoSize = true };
            g2.Height = 92;
            g2.Controls.AddRange(new Control[] { _overwrite, _openX });
            y += g2.Height + 10;

            var g3 = G("압축하기");
            g3.Controls.Add(new Label { Text = "기본 형식", Location = new Point(14, 30), AutoSize = true });
            _format = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Location = new Point(160, 26), Width = 120 };
            _format.Items.AddRange(new object[] { "ZIP", "7Z", "TAR", "TAR.GZ", "TAR.BZ2", "TAR.XZ" });
            g3.Controls.Add(new Label { Text = "기본 레벨", Location = new Point(14, 62), AutoSize = true });
            _level = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Location = new Point(160, 58), Width = 120 };
            _level.Items.AddRange(new object[] { "저장", "빠르게", "보통", "높게", "최고" });
            _openA = new CheckBox { Text = "압축이 끝나면 파일 위치 열기", Location = new Point(14, 90), AutoSize = true };
            g3.Height = 122;
            g3.Controls.AddRange(new Control[] { _format, _level, _openA });
            y += g3.Height + 10;

            var g4 = G("업데이트와 오류 신고");
            g4.Controls.Add(new Label { Text = "portal 주소", Location = new Point(14, 30), AutoSize = true });
            _portal = new TextBox { Location = new Point(160, 26), Width = 270 };
            _autoUpd = new CheckBox { Text = "시작할 때 새 버전 확인 (하루 한 번)", Location = new Point(14, 56), AutoSize = true };
            _report = new CheckBox { Text = "오류가 나면 기록해 두었다가 다음 실행 때 자동으로 보내기", Location = new Point(14, 82), AutoSize = true };
            g4.Controls.Add(new Label { Text = "오류 접수 주소", Location = new Point(14, 112), AutoSize = true });
            _reportUrl = new TextBox { Location = new Point(160, 108), Width = 270 };
            var logs = new LinkLabel { Text = "오류 기록 폴더 열기", Location = new Point(160, 138), AutoSize = true };
            logs.LinkClicked += (s2, e2) => { System.IO.Directory.CreateDirectory(OpLog.Root); Ui.OpenFolder(OpLog.Root); };
            g4.Height = 166;
            g4.Controls.AddRange(new Control[] { _portal, _autoUpd, _report, _reportUrl, logs });
            y += g4.Height + 10;

            _close = new CheckBox { Text = "작업이 끝나면 진행 창 자동으로 닫기", Location = new Point(24, y), AutoSize = true };

            var ok = Ui.MakeButton("확인", true); ok.Location = new Point(272, 588);
            var cancel = Ui.MakeButton("취소"); cancel.Location = new Point(376, 588); cancel.DialogResult = DialogResult.Cancel;
            ok.Click += (s, e) => Save();
            Controls.AddRange(new Control[] { g1, g2, g3, g4, _close, ok, cancel });
            AcceptButton = ok; CancelButton = cancel;

            _menu.Checked = ShellIntegration.IsRegistered();
            _classic.Checked = ShellIntegration.ClassicMenuEnabled;
            _overwrite.SelectedIndex = (int)Settings.Overwrite;
            _openX.Checked = Settings.OpenFolderAfterExtract;
            _openA.Checked = Settings.OpenFolderAfterCompress;
            _format.SelectedIndex = (int)Settings.DefaultFormat;
            _level.SelectedIndex = Math.Max(0, Array.IndexOf(new[] { 0, 1, 5, 7, 9 }, Settings.DefaultLevel));
            _close.Checked = Settings.CloseWhenDone;
            _portal.Text = Settings.PortalUrl;
            _autoUpd.Checked = Settings.AutoCheckUpdates;
            _report.Checked = Settings.SendErrorReports;
            _reportUrl.Text = Settings.ReportUrl;
        }

        void Save()
        {
            try
            {
                if (_menu.Checked) ShellIntegration.Register(_exe);
                else if (ShellIntegration.IsRegistered()) ShellIntegration.Unregister();

                if (_classic.Visible && _classic.Checked != ShellIntegration.ClassicMenuEnabled)
                {
                    ShellIntegration.SetClassicMenu(_classic.Checked);
                    var a = MessageBox.Show(this, "메뉴 변경을 적용하려면 탐색기를 다시 시작해야 합니다.\n지금 다시 시작할까요? (열린 탐색기 창이 닫힙니다)",
                        "SparkZip", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                    if (a == DialogResult.Yes) ShellIntegration.RestartExplorer();
                }
            }
            catch (Exception ex) { Ui.Error(this, "메뉴를 등록하지 못했습니다.\n" + ex.Message); return; }

            Settings.Overwrite = (OverwriteMode)_overwrite.SelectedIndex;
            Settings.OpenFolderAfterExtract = _openX.Checked;
            Settings.OpenFolderAfterCompress = _openA.Checked;
            Settings.DefaultFormat = (CompressFormat)_format.SelectedIndex;
            Settings.DefaultLevel = new[] { 0, 1, 5, 7, 9 }[_level.SelectedIndex];
            Settings.CloseWhenDone = _close.Checked;
            Settings.PortalUrl = _portal.Text;
            Settings.AutoCheckUpdates = _autoUpd.Checked;
            Settings.SendErrorReports = _report.Checked;
            Settings.ReportUrl = _reportUrl.Text;
            DialogResult = DialogResult.OK;
            Close();
        }
    }
}
