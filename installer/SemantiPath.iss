#ifndef AppSource
  #error AppSource is required
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif
#define AppVersion "0.10.0"
#ifdef QaInstall
  #define AppIdentity "{{BF3601DA-4D66-44ED-A708-3A1063F795F3}"
  #define AppLabel "SemantiPath QA"
  #define SetupName "SemantiPath-" + AppVersion + "-QA-setup"
#else
  #define AppIdentity "{{710AC302-307B-4E27-A2D7-34D38DD33A11}"
  #define AppLabel "SemantiPath"
  #define SetupName "SemantiPath-" + AppVersion + "-win-x64-setup"
#endif
[Setup]
AppId={#AppIdentity}
AppName={#AppLabel}
AppVersion={#AppVersion}
AppPublisher=SemantiPath contributors
DefaultDirName={localappdata}\Programs\SemantiPath
DefaultGroupName={#AppLabel}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.26100
OutputDir={#OutputDir}
OutputBaseFilename={#SetupName}
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
SetupIconFile=..\src\windows\Assets\SemantiPath.ico
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\SemantiPath.exe
CloseApplications=no
RestartApplications=no
LicenseFile=..\LICENSE

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "contextmenu"; Description: "Add SemantiPath context menu entries (keeps the existing Windows menu style)"; Flags: checkedonce
Name: "desktopicon"; Description: "Create a desktop shortcut"; Flags: unchecked

[Files]
Source: "{#AppSource}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\SemantiPath"; Filename: "{app}\SemantiPath.exe"
Name: "{group}\Restore original display names"; Filename: "{app}\SemantiPath.exe"; Parameters: "--restore"
Name: "{autodesktop}\SemantiPath"; Filename: "{app}\SemantiPath.exe"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Classes\*\shell\SemantiPath"; ValueType: string; ValueName: ""; ValueData: "SemantiPath - Edit signature"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\*\shell\SemantiPath"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\SemantiPath.exe"; Tasks: contextmenu
Root: HKCU; Subkey: "Software\Classes\*\shell\SemantiPath\command"; ValueType: string; ValueName: ""; ValueData: """{app}\SemantiPath.exe"" --sign ""%1"""; Tasks: contextmenu
Root: HKCU; Subkey: "Software\Classes\Directory\shell\SemantiPath"; ValueType: string; ValueName: ""; ValueData: "SemantiPath - Edit signature"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\Directory\shell\SemantiPath"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\SemantiPath.exe"; Tasks: contextmenu
Root: HKCU; Subkey: "Software\Classes\Directory\shell\SemantiPath\command"; ValueType: string; ValueName: ""; ValueData: """{app}\SemantiPath.exe"" --sign ""%1"""; Tasks: contextmenu

[Run]
Filename: "{app}\SemantiPath.exe"; Description: "Open SemantiPath"; Flags: nowait postinstall skipifsilent

[Code]
function StopAndRestore(): Boolean;
var
  Code: Integer;
begin
  Result := True;
  if FileExists(ExpandConstant('{app}\SemantiPath.exe')) then
    Result := Exec(ExpandConstant('{app}\SemantiPath.exe'), '--shutdown', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
  if Result then Sleep(500);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not StopAndRestore() then Result := 'Display-name recovery failed. Open SemantiPath recovery records before upgrading.';
end;

function InitializeUninstall(): Boolean;
begin
  Result := StopAndRestore();
  if not Result then MsgBox('Some display names could not be restored. The application and recovery resources have been kept.', mbError, MB_OK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Existing: String;
begin
  if CurUninstallStep = usUninstall then
    if RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'SemantiPath', Existing) then
      if Pos(ExpandConstant('{app}\SemantiPath.exe'), Existing) > 0 then
        RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'SemantiPath');
end;
