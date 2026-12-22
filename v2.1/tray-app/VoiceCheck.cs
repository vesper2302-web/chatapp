using System;
using System.Diagnostics;
using System.Threading;
namespace Xingyu {
  class VoiceCheck {
    static bool Running(){ return Process.GetProcessesByName("breeze-server").Length!=0; }
    static int Main() {
      if (Running()) return 2;
      var start=new ProcessStartInfo("node.exe", @"tray-app\voice-check.mjs") {
        UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true, RedirectStandardError=true
      };
      start.EnvironmentVariables["XINGYU_TRAY_TTS"]="1";
      var ready=new ManualResetEvent(false);
      using(var owned=new OwnedProcess(start,"check",new LogBuffer(),line=>{
        Console.WriteLine(line);
        if(line=="audio-ready") ready.Set();
      })) {
        Thread.Sleep(350);
        if(Running())return 3;
        for(int i=0;i<600 && owned.IsRunning && !ready.WaitOne(100);i++){}
        if(!ready.WaitOne(0)||!Running())return 4;
      }
      for(int i=0;i<50 && Running();i++) Thread.Sleep(100);
      Console.WriteLine("Breeze stopped: "+!Running());
      return Running()?5:0;
    }
  }
}
