; Made by `nsh package --target windows`; compile with Inno Setup 6 (ISCC.exe).
[Setup]
AppId=com.mr54.redmispeakertray
AppName=RedmiSpeakerTray
AppVersion=1.2.0
AppVerName=RedmiSpeakerTray 1.2.0
DefaultDirName={autopf}\RedmiSpeakerTray
DefaultGroupName=RedmiSpeakerTray
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputBaseFilename=RedmiSpeakerTray-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
UninstallDisplayIcon={app}\RedmiSpeakerTray.exe
UninstallDisplayName=RedmiSpeakerTray
SetupIconFile=RedmiSpeakerTray\nsh\icon.ico

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
Type: filesandordirs; Name: "{app}\nsh"

[Files]
Source: "RedmiSpeakerTray\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\RedmiSpeakerTray"; Filename: "{app}\RedmiSpeakerTray.exe"; AppUserModelID: "com.mr54.redmispeakertray"
Name: "{autodesktop}\RedmiSpeakerTray"; Filename: "{app}\RedmiSpeakerTray.exe"; AppUserModelID: "com.mr54.redmispeakertray"; Tasks: desktopicon

[Run]
Filename: "{app}\RedmiSpeakerTray.exe"; Description: "{cm:LaunchProgram,RedmiSpeakerTray}"; Flags: nowait postinstall skipifsilent

[Code]
function NshExpandEnvironmentStrings(Source: String; Target: String; Size: DWORD): DWORD;
  external 'ExpandEnvironmentStringsW@kernel32.dll stdcall';

function NshExpand(const Value: String): String;
var
  Buffer: String;
  Size: DWORD;
begin
  Result := Value;
  Size := NshExpandEnvironmentStrings(Value, #0, 0);
  if Size = 0 then
    Exit;
  SetLength(Buffer, Size);
  if NshExpandEnvironmentStrings(Value, Buffer, Size) > 0 then
    Result := Copy(Buffer, 1, Size - 1);
end;

function NshProgram(Command: String): String;
var
  Quote: Integer;
begin
  StringChangeEx(Command, #9, ' ', True);
  Result := TrimLeft(Command);
  if Copy(Result, 1, 1) = '"' then
  begin
    Delete(Result, 1, 1);
    Quote := Pos('"', Result);
    if Quote > 0 then
      Result := Copy(Result, 1, Quote - 1);
  end
  else if Pos(' ', Result) > 0 then
    Result := Copy(Result, 1, Pos(' ', Result) - 1);
  StringChangeEx(Result, '/', '\', True);
  if CompareText(Copy(Result, 1, 8), '\\?\UNC\') = 0 then
    Result := '\' + Copy(Result, 8, Length(Result))
  else if Copy(Result, 1, 4) = '\\?\' then
    Delete(Result, 1, 4);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Command, Exe: String;
begin
  if CurUninstallStep <> usUninstall then
    Exit;
  RegDeleteKeyIncludingSubkeys(HKEY_CURRENT_USER, 'Software\Classes\AppUserModelId\com.mr54.redmispeakertray');
  RegDeleteKeyIncludingSubkeys(HKEY_CURRENT_USER, 'Software\Classes\CLSID\{868894BD-6282-4F63-94E6-F3B62EF8A1BB}');
  if not RegQueryStringValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'com.mr54.redmispeakertray', Command) then
    Exit;
  Exe := ExpandConstant('{app}') + '\RedmiSpeakerTray.exe';
  if (CompareText(NshProgram(Command), Exe) = 0)
    or (CompareText(NshProgram(NshExpand(Command)), Exe) = 0) then
    RegDeleteValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'com.mr54.redmispeakertray');
end;
