// Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT
using System;
using System.Diagnostics;
using System.IO;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class Channel {
    const string Product = "Phase Visualizer Local";
    const string Runtime = "phase-win-x64-electron43-r16";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), Product);
    static readonly string Feed = Path.Combine(Root, "channel");
    static readonly string State = Path.Combine(Root, "active.txt");
    static readonly string Log = Path.Combine(Root, "channel.log");
    static readonly string Staged = Path.Combine(Root, "staged.asar");
    static string SlotPath(string slot) { return Path.Combine(Root,"versions",slot); }
    static string Profile(string slot) { return Path.Combine(Data,"profiles",slot); }
    static string Active() {
        string slot=File.ReadAllText(State).Trim();
        if (!Regex.IsMatch(slot, @"^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-f0-9]{32})?\z")) throw new IOException("Некорректная запись активной версии.");
        return slot;
    }
    static void CheckPath(string file) {
        for (string p=Path.GetFullPath(file);p!=null;p=Path.GetDirectoryName(p))
            if ((File.Exists(p)||Directory.Exists(p)) && (File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)
                throw new IOException("Ссылка в пути: "+p);
    }
    sealed class Release {
        public Version Version;
        public string Hash;
        public long Size;
        public string Notes;
    }
    static byte[] ReadSmall(string name,int max) {
        string p=Path.Combine(Feed,name); CheckPath(p);
        using(var s=File.OpenRead(p)){
            if(s.Length>max)throw new IOException("Слишком большой файл описания.");
            using(var r=new BinaryReader(s))return r.ReadBytes((int)s.Length);
        }
    }
    static Release ReadRelease() {
        byte[] raw=ReadSmall("release.txt",8192),sig=ReadSmall("release.sig",1024);
        using(var rsa=new RSACryptoServiceProvider()){
            rsa.PersistKeyInCsp=false; rsa.FromXmlString(LocalTrust.PublicXml);
            if(!rsa.VerifyData(raw,"SHA256",sig))throw new CryptographicException("Недействительная подпись выпуска.");
        }
        string[] fields=Encoding.UTF8.GetString(raw).TrimEnd('\n').Split('\n');
        if(fields.Length!=7||fields[0]!=Product||fields[1]!=Runtime||
           !Regex.IsMatch(fields[2],@"^\d{1,4}\.\d{1,4}\.\d{1,4}\z")||
           !Regex.IsMatch(fields[3],"^[0-9A-F]{64}\\z"))throw new IOException("Неподходящий выпуск.");
        var rel=new Release {Version=new Version(fields[2]),Hash=fields[3],Size=long.Parse(fields[4],CultureInfo.InvariantCulture),Notes=fields[6]};
        if(rel.Size<1024||rel.Size>134217728||DateTime.UtcNow>=DateTime.ParseExact(fields[5],"yyyy-MM-dd",CultureInfo.InvariantCulture,DateTimeStyles.AssumeUniversal|DateTimeStyles.AdjustToUniversal))throw new IOException("Истёк срок или неверен размер пакета.");
        return rel;
    }
    static void VerifiedCopy(string from,string to,Release rel) {
        CheckPath(from); CheckPath(to);
        using(var s=new FileStream(from,FileMode.Open,FileAccess.Read,FileShare.Read))
        using(var sha=SHA256.Create()){
            if(s.Length!=rel.Size||BitConverter.ToString(sha.ComputeHash(s)).Replace("-","")!=rel.Hash)throw new IOException("Контрольная сумма пакета не совпала.");
            s.Position=0;
            using(var dest=new FileStream(to,FileMode.CreateNew,FileAccess.Write,FileShare.None)){s.CopyTo(dest);dest.Flush(true);}
        }
    }
    static void CopyTree(string from,string to,bool profile) {
        CheckPath(from);CheckPath(to);Directory.CreateDirectory(to);
        foreach(string entry in Directory.GetFileSystemEntries(from)){
            string name=Path.GetFileName(entry);
            if(profile && Regex.IsMatch(name,@"^(instances|updates|Crashpad|Cache|Code Cache|GPUCache|LOCK|Singleton.*|phase-copy-receipt\.json|\.ready-.*)$",RegexOptions.IgnoreCase))continue;
            CheckPath(entry);
            string dest=Path.Combine(to,name);
            if(Directory.Exists(entry))CopyTree(entry,dest,profile);
            else if(profile||!name.Equals("app.asar",StringComparison.OrdinalIgnoreCase))File.Copy(entry,dest,false);
        }
    }
    static Process Launch(string slot,string arg) {
        string bin=Path.Combine(SlotPath(slot),"Phase Visualizer.exe");
        return Process.Start(new ProcessStartInfo(bin,arg){WorkingDirectory=SlotPath(slot),UseShellExecute=false});
    }
    static void Commit(string slot) {
        string tmp=State+"-"+Guid.NewGuid().ToString("N");File.WriteAllText(tmp,slot);
        File.Replace(tmp,State,null);
    }
    static void Apply(string oldSlot, Release rel,int parent) {
        string slot=rel.Version+"-"+Guid.NewGuid().ToString("N");
        string dir=SlotPath(slot),profile=Profile(slot);
        Process candidate=null;
        using(var app=Process.GetProcessById(parent)){
            if(!String.Equals(app.MainModule.FileName,Path.Combine(SlotPath(oldSlot),"Phase Visualizer.exe"),StringComparison.OrdinalIgnoreCase))throw new IOException("Неверный процесс приложения.");
            CopyTree(SlotPath(oldSlot),dir,false);
            VerifiedCopy(Staged,Path.Combine(dir,"resources","app.asar"),rel);
            File.AppendAllText(Log,"Prepared "+slot+Environment.NewLine);
            Console.WriteLine("READY");
            if(!app.WaitForExit(30000))throw new IOException("Приложение ещё открыто.");
        }
        try {
            CopyTree(Profile(oldSlot),profile,true);
            File.AppendAllText(Log,"Profile copied "+slot+Environment.NewLine);
            string health=Path.Combine(profile,".ready-"+slot);
            candidate=Launch(slot,"--phase-confirm-launch");
            var until=Stopwatch.StartNew();
            while(until.ElapsedMilliseconds<65000&&!candidate.HasExited){
                if(File.Exists(health)&&File.ReadAllText(health)==slot){
                    Commit(slot);File.AppendAllText(Log,"Committed "+slot+Environment.NewLine);return;
                }
                Thread.Sleep(150);
            }
            throw new IOException("Новая версия не подтвердила открытие сцены.");
        }catch{
            if(candidate!=null&&!candidate.HasExited){candidate.Kill();candidate.WaitForExit(8000);}
            Launch(oldSlot,"");File.AppendAllText(Log,"Restored "+oldSlot+Environment.NewLine);throw;
        }
    }
    [STAThread] static int Main(string[] args) {
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling",false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths",false);
        string op=args.Length==0?"open":args[0];
        try {
            if(op!="open"){
                Console.SetOut(new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)){AutoFlush=true});
                Console.SetError(new StreamWriter(Console.OpenStandardError(),new UTF8Encoding(false)){AutoFlush=true});
            }
            using(var gate=new Mutex(false,@"Local\PhaseVisualizerLocal-"+LocalTrust.Id)){
                bool acquired;try{acquired=gate.WaitOne(0);}catch(AbandonedMutexException){acquired=true;}
                if(!acquired)throw new IOException("Обновление уже выполняется.");
                try {
                    string slot=Active();
                    if(op=="open"){Launch(slot,"");return 0;}
                    var rel=ReadRelease();
                    int cmp=rel.Version.CompareTo(new Version(slot.Split('-')[0]));
                    if(cmp<0)throw new IOException("Устаревший выпуск.");
                    if(op=="check"){Console.Write(rel.Version+"\n"+rel.Notes);return 0;}
                    if(cmp==0)throw new IOException("Установлена актуальная версия.");
                    if(op=="stage"){
                        string tmp=Staged+"-"+Guid.NewGuid().ToString("N");
                        VerifiedCopy(Path.Combine(Feed,rel.Version+".asar"),tmp,rel);
                        if(File.Exists(Staged))File.Replace(tmp,Staged,null);else File.Move(tmp,Staged);
                    }else if(op=="apply"&&args.Length==2)Apply(slot,rel,int.Parse(args[1]));
                    else throw new IOException("Неизвестная команда.");
                }finally{gate.ReleaseMutex();}
            }
            return 0;
        }catch(Exception e){
            try{File.AppendAllText(Log,DateTime.UtcNow.ToString("s")+" "+e.Message+Environment.NewLine);}catch{}
            try{Console.Error.WriteLine(e.Message);}catch(IOException){}
            if(op=="open")MessageBox.Show(e.Message,Product);return 1;
        }
    }
}
