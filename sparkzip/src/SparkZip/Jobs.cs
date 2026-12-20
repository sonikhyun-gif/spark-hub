using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;

namespace SparkZip
{
    public sealed class JobContext
    {
        public CancellationToken Token;
        public Action<int, string> Progress;
        /// <summary>(archive, isRetry) -> password or null when the user cancels.</summary>
        public Func<string, bool, string> AskPassword;
        /// <summary>Passwords that already worked in this batch (tried first on the next archive).</summary>
        public List<string> KnownPasswords = new List<string>();
    }

    public abstract class Job
    {
        public string Title;       // shown in the progress window
        public string Subject;     // file name being processed
        public string ResultPath;  // what was created (for "open folder")
        public abstract RunResult Execute(JobContext ctx);
        public virtual bool IsExtract { get { return true; } }
        public virtual string Operation { get { return GetType().Name; } }
    }

    public enum ExtractMode { Smart, OwnFolder, Into }

    public sealed class ExtractJob : Job
    {
        public string Archive;
        public ExtractMode Mode;
        public string Dest;                 // Into: target folder; Smart/OwnFolder: optional parent
        public List<string> OnlyPaths;      // Into only
        public OverwriteMode Overwrite = OverwriteMode.Rename;
        public string Password;

        public override string Operation { get { return Mode == ExtractMode.Smart ? "x-smart" : Mode == ExtractMode.OwnFolder ? "x-folder" : "x-to"; } }

        public ExtractJob(string archive, ExtractMode mode, string dest = null)
        {
            Archive = archive; Mode = mode; Dest = dest;
            Title = "압축 푸는 중";
            Subject = Path.GetFileName(archive);
        }

        public override RunResult Execute(JobContext ctx)
        {
            if (!File.Exists(Archive)) return new RunResult { ExitCode = 2, Error = "파일을 찾을 수 없습니다: " + Archive };
            string pw = Password;
            bool compound = ArchiveNames.IsCompoundTar(Archive);
            bool usedKnown = false;
            if (pw == null && !compound)
            {
                var list = SevenZip.List(Archive, null);
                if (list.NeedsPassword)
                {
                    // Try the password that worked for the previous archive in this batch first
                    // (handy for split sets and bundles sharing one password).
                    if (ctx.KnownPasswords.Count > 0) { pw = ctx.KnownPasswords[0]; usedKnown = true; }
                    else
                    {
                        pw = ctx.AskPassword(Archive, false);
                        if (pw == null) return new RunResult { Cancelled = true };
                    }
                }
                else if (!list.Ok)
                {
                    string why = list.Error.Trim();
                    return new RunResult { ExitCode = list.ExitCode == 0 ? 2 : list.ExitCode, Error = "압축 파일을 열 수 없습니다. 지원하지 않는 형식이거나 손상된 파일입니다." + (why.Length > 0 ? "\n" + why : "") };
                }
            }
            while (true)
            {
                RunResult r;
                string created;
                switch (Mode)
                {
                    case ExtractMode.Into:
                        r = Engine.ExtractInto(Archive, Dest, pw, Overwrite, OnlyPaths, ctx.Progress, ctx.Token);
                        ResultPath = Dest;
                        break;
                    default:
                        r = Engine.ExtractBeside(Archive, Dest, Mode == ExtractMode.Smart ? Engine.Placement.Smart : Engine.Placement.OwnFolder,
                            pw, ctx.Progress, ctx.Token, out created);
                        ResultPath = created;
                        break;
                }
                if (r.Cancelled || !r.WrongPassword)
                {
                    if (r.Ok && pw != null && !ctx.KnownPasswords.Contains(pw)) ctx.KnownPasswords.Insert(0, pw);
                    return r;
                }
                pw = ctx.AskPassword(Archive, !usedKnown);
                usedKnown = false;
                if (pw == null) return new RunResult { Cancelled = true };
            }
        }
    }

    public sealed class CompressJob : Job
    {
        public List<string> Inputs;
        public CompressOptions Options;

        public CompressJob(List<string> inputs, CompressOptions o)
        {
            Inputs = inputs; Options = o;
            Title = "압축하는 중";
            Subject = Path.GetFileName(o.OutputPath);
        }

        public override bool IsExtract { get { return false; } }
        public override string Operation { get { return "a-" + Options.Format.ToString().ToLowerInvariant(); } }

        public override RunResult Execute(JobContext ctx)
        {
            OpLog.W("inputs: " + string.Join(" | ", Inputs) + "  ->  " + Options.OutputPath + "  level " + Options.Level
                + (string.IsNullOrEmpty(Options.Password) ? "" : "  (password)") + (string.IsNullOrEmpty(Options.VolumeSize) ? "" : "  split " + Options.VolumeSize));
            ResultPath = Options.OutputPath;
            return Engine.Compress(Inputs, Options, ctx.Progress, ctx.Token);
        }
    }

    /// <summary>Runs an arbitrary 7z command (test, delete, add) with progress.</summary>
    public sealed class RawJob : Job
    {
        public List<string> Args;
        public string WorkDir;
        public bool Extract;
        public RawJob(string title, string subject, List<string> args, string workDir, bool extract = false)
        {
            Title = title; Subject = subject; Args = args; WorkDir = workDir; Extract = extract;
        }
        public override bool IsExtract { get { return Extract; } }
        public override string Operation { get { return Args.Count > 0 ? "raw-" + Args[0] : "raw"; } }
        public override RunResult Execute(JobContext ctx) { return SevenZip.Run(Args, WorkDir, ctx.Progress, ctx.Token); }
    }
}
