; Timecode Logger – Windows installer (Inno Setup 6). Built by .github/workflows/windows.yml:
;   ISCC /DAppVersion=1.4.10 /DSrcDir=<packaged app> /DOutDir=out /DLangFile=<Slovak.isl or Czech.isl> build\windows.iss
; Per-user install (no admin): %LOCALAPPDATA%\Programs\Timecode Logger – the app updates itself there.
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SrcDir
  #define SrcDir "..\stage\Timecode Logger"
#endif
#ifndef OutDir
  #define OutDir "..\out"
#endif
#ifndef LangFile
  #define LangFile "compiler:Default.isl"
#endif
[Setup]
AppId={{B2D94F17-6A3C-4E58-8F0A-7C1E5D93A624}
AppName=Timecode Logger
AppVersion={#AppVersion}
AppVerName=Timecode Logger {#AppVersion}
AppPublisher=CREATIVISION s. r. o.
AppPublisherURL=https://github.com/s6f8ws6nmf-wq/Timecode-Logger
DefaultDirName={localappdata}\Programs\Timecode Logger
DefaultGroupName=Timecode Logger
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
OutputDir={#OutDir}
OutputBaseFilename=Timecode-Logger-Windows-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Timecode Logger.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
[Languages]
Name: "sk"; MessagesFile: "{#LangFile}"
[Tasks]
Name: "desktopicon"; Description: "Ikona na pracovnej ploche"; Flags: unchecked
[Files]
Source: "{#SrcDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{autoprograms}\Timecode Logger"; Filename: "{app}\Timecode Logger.exe"
Name: "{autodesktop}\Timecode Logger"; Filename: "{app}\Timecode Logger.exe"; Tasks: desktopicon
[Run]
Filename: "{app}\Timecode Logger.exe"; Description: "Spustiť Timecode Logger"; Flags: nowait postinstall skipifsilent
