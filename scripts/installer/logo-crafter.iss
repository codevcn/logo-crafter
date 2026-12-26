; Logo Crafter v0.4.0 Windows Thin Installer (Inno Setup 6)
; Installs:
;   1. Pristine 10-file Agent Skill -> {app}\skill\logo-crafter\
;   2. LICENSE & THIRD-PARTY-NOTICES.md -> {app}\
;   3. @logo-crafter/cli via async hidden `npm.cmd install -g --prefix "{app}\cli" "{tmp}\logo-crafter-cli-<ver>.tgz" --omit=dev --no-audit --no-fund`
;   4. User PATH entry (prepends {app}\cli to HKCU\Environment\Path, without LOGOCRAFTER_CLI_BIN)
;   5. Checked-by-default global AI Agent Skill copies (Codex CLI, Antigravity, Claude Code)

#ifndef AppVersion
  #define AppVersion "0.4.0"
#endif
#ifndef RepoRoot
  #define RepoRoot "..\.."
#endif
#ifndef CliTarballPath
  #define CliTarballPath RepoRoot + "\.out\release\v" + AppVersion + "\logo-crafter-cli-" + AppVersion + ".tgz"
#endif
#ifndef OutputDir
  #define OutputDir RepoRoot + "\.out\release\v" + AppVersion
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "logo-crafter-setup-" + AppVersion + "-win-x64"
#endif

#define SkillSourceDir RepoRoot + "\skills\logo-crafter"
#define CliTarballName "logo-crafter-cli-" + AppVersion + ".tgz"

#define EmitSkillEntry(str SrcRel, str DestSub, str DestRoot, str TaskClause) \
  'Source: "' + SkillSourceDir + '\' + SrcRel + '"; DestDir: "' + DestRoot + DestSub + '"; ' + TaskClause + 'Flags: ignoreversion' + NewLine

#define EmitSkillBundle(str DestRoot, str TaskClause) \
  EmitSkillEntry("SKILL.md", "", DestRoot, TaskClause) + \
  EmitSkillEntry("assets\design-brief-template.md", "\assets", DestRoot, TaskClause) + \
  EmitSkillEntry("assets\tokens-usage.css", "\assets", DestRoot, TaskClause) + \
  EmitSkillEntry("assets\web-head-snippet.html", "\assets", DestRoot, TaskClause) + \
  EmitSkillEntry("references\cli-workflows.md", "\references", DestRoot, TaskClause) + \
  EmitSkillEntry("references\context-discovery.md", "\references", DestRoot, TaskClause) + \
  EmitSkillEntry("references\design-principles.md", "\references", DestRoot, TaskClause) + \
  EmitSkillEntry("references\integration-guides.md", "\references", DestRoot, TaskClause) + \
  EmitSkillEntry("references\prompt-engineering.md", "\references", DestRoot, TaskClause) + \
  EmitSkillEntry("scripts\check-tool.mjs", "\scripts", DestRoot, TaskClause)

[Setup]
AppId={{B7E4E8E2-6C6E-4D1F-9B6A-5E3D2E9D0200}
AppName=Logo Crafter
AppVersion={#AppVersion}
AppVerName=Logo Crafter {#AppVersion}
AppPublisher=Logo Crafter Contributors
DefaultDirName={localappdata}\LogoCrafter
DefaultGroupName=Logo Crafter
DisableProgramGroupPage=yes
DisableWelcomePage=no
AllowNoIcons=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
RedirectionGuard=no
ChangesEnvironment=yes
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
SetupIconFile={#RepoRoot}\assets\brand\favicons\favicon.ico
UninstallDisplayName=Logo Crafter ({#AppVersion})
UninstallDisplayIcon={app}\favicon.ico
WizardImageFile={#RepoRoot}\assets\brand\installer\wizard-panel.png
WizardSmallImageFile={#RepoRoot}\assets\brand\installer\wizard-small.png
WizardImageBackColor=#FFFFFF
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
VersionInfoVersion={#AppVersion}.0
VersionInfoProductName=Logo Crafter
VersionInfoProductVersion={#AppVersion}
VersionInfoDescription=Logo Crafter Thin Installer (CLI + AI Agent Skills)
LicenseFile={#RepoRoot}\LICENSE

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "skill_codex"; Description: "Codex CLI / Agent Skills (%USERPROFILE%\.agents\skills\logo-crafter)"; GroupDescription: "Install 10-file Agent Skill into global AI agent directories:"
Name: "skill_antigravity"; Description: "Antigravity Global Config (%USERPROFILE%\.gemini\config\skills\logo-crafter)"; GroupDescription: "Install 10-file Agent Skill into global AI agent directories:"
Name: "skill_claude"; Description: "Claude Code Personal Skills (%USERPROFILE%\.claude\skills\logo-crafter)"; GroupDescription: "Install 10-file Agent Skill into global AI agent directories:"

[InstallDelete]
; Ensure clean upgrade without stale files inside Skill folders ({app}\cli is cleaned in PrepareToInstall before npm install)
Type: filesandordirs; Name: "{app}\skill\logo-crafter"
Type: filesandordirs; Name: "{code:GetUserProfileDir}\.agents\skills\logo-crafter"; Tasks: skill_codex
Type: filesandordirs; Name: "{code:GetUserProfileDir}\.gemini\config\skills\logo-crafter"; Tasks: skill_antigravity
Type: filesandordirs; Name: "{code:GetUserProfileDir}\.claude\skills\logo-crafter"; Tasks: skill_claude

[Dirs]
; Pre-create global parent skill directories as never-uninstalled so uninstall NEVER removes parent .agents\skills, .gemini\config\skills, or .claude\skills
Name: "{code:GetUserProfileDir}\.agents"; Tasks: skill_codex; Flags: uninsneveruninstall
Name: "{code:GetUserProfileDir}\.agents\skills"; Tasks: skill_codex; Flags: uninsneveruninstall
Name: "{code:GetUserProfileDir}\.gemini"; Tasks: skill_antigravity; Flags: uninsneveruninstall
Name: "{code:GetUserProfileDir}\.gemini\config"; Tasks: skill_antigravity; Flags: uninsneveruninstall
Name: "{code:GetUserProfileDir}\.gemini\config\skills"; Tasks: skill_antigravity; Flags: uninsneveruninstall
Name: "{code:GetUserProfileDir}\.claude"; Tasks: skill_claude; Flags: uninsneveruninstall
Name: "{code:GetUserProfileDir}\.claude\skills"; Tasks: skill_claude; Flags: uninsneveruninstall

[Files]
; Prerequisite artifacts extracted on demand in PrepareToInstall
Source: "{#CliTarballPath}"; DestName: "{#CliTarballName}"; Flags: dontcopy noencryption
Source: "{#SkillSourceDir}\scripts\check-tool.mjs"; DestName: "check-tool.mjs"; Flags: dontcopy noencryption

Source: "{#RepoRoot}\LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#RepoRoot}\THIRD-PARTY-NOTICES.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#RepoRoot}\assets\brand\favicons\favicon.ico"; DestDir: "{app}"; Flags: ignoreversion

; Permanent 10-file Skill installation under {app}\skill\logo-crafter
#emit EmitSkillBundle("{app}\skill\logo-crafter", "")

; Optional (checked-by-default) global AI Agent Skill copies
#emit EmitSkillBundle("{code:GetUserProfileDir}\.agents\skills\logo-crafter", "Tasks: skill_codex; ")
#emit EmitSkillBundle("{code:GetUserProfileDir}\.gemini\config\skills\logo-crafter", "Tasks: skill_antigravity; ")
#emit EmitSkillBundle("{code:GetUserProfileDir}\.claude\skills\logo-crafter", "Tasks: skill_claude; ")

[Registry]
Root: HKCU; Subkey: "Software\LogoCrafter"; Flags: uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\LogoCrafter\Installer"; ValueType: string; ValueName: "CliPrefixDir"; ValueData: "{app}\cli"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\LogoCrafter\Installer"; ValueType: string; ValueName: "SkillPathCodex"; ValueData: "{code:GetUserProfileDir}\.agents\skills\logo-crafter"; Tasks: skill_codex; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\LogoCrafter\Installer"; ValueType: string; ValueName: "SkillPathAntigravity"; ValueData: "{code:GetUserProfileDir}\.gemini\config\skills\logo-crafter"; Tasks: skill_antigravity; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\LogoCrafter\Installer"; ValueType: string; ValueName: "SkillPathClaude"; ValueData: "{code:GetUserProfileDir}\.claude\skills\logo-crafter"; Tasks: skill_claude; Flags: uninsdeletekey

[Icons]
Name: "{group}\Logo Crafter - Setup Cloudflare Credentials"; Filename: "{cmd}"; Parameters: "/k """"{app}\cli\logocrafter.cmd"" setup"""; WorkingDir: "{app}"; IconFilename: "{app}\favicon.ico"; Comment: "Configure optional Cloudflare Workers AI credentials and daily Neuron quota"
Name: "{group}\Logo Crafter - Verify Installation"; Filename: "{cmd}"; Parameters: "/k ""node ""{app}\skill\logo-crafter\scripts\check-tool.mjs"" --mode local --json"""; WorkingDir: "{app}"; IconFilename: "{app}\favicon.ico"; Comment: "Verify Logo Crafter CLI and Skill readiness"
Name: "{group}\Uninstall Logo Crafter"; Filename: "{uninstallexe}"; WorkingDir: "{app}"; IconFilename: "{app}\favicon.ico"

[Run]
Filename: "{cmd}"; Parameters: "/k ""node ""{app}\skill\logo-crafter\scripts\check-tool.mjs"" --mode local --json"""; WorkingDir: "{app}"; Description: "Verify setup in terminal (node check-tool.mjs --mode local --json)"; Flags: postinstall nowait skipifsilent unchecked
Filename: "{cmd}"; Parameters: "/k """"{app}\cli\logocrafter.cmd"" setup"""; WorkingDir: "{app}"; Description: "Configure optional Cloudflare Workers AI credentials (logocrafter setup)"; Flags: postinstall nowait skipifsilent unchecked

[UninstallDelete]
; Remove CLI prefix and Skill copy inside {app}; preserve {app} if user state (credentials.txt / ledger.json) exists
Type: filesandordirs; Name: "{app}\cli"
Type: filesandordirs; Name: "{app}\skill"
Type: dirifempty; Name: "{app}"

[Code]
const
  MIN_NODE_MAJOR = 22;
  MIN_NODE_MINOR = 12;
  MIN_NODE_PATCH = 0;

  SEE_MASK_NOCLOSEPROCESS = $00000040;
  SEE_MASK_FLAG_NO_UI     = $00000400;
  WAIT_OBJECT_0           = $00000000;
  WAIT_TIMEOUT            = $00000102;
  PM_REMOVE               = $0001;

type
  TShellExecuteInfoW = record
    cbSize: DWORD;
    fMask: Cardinal;
    Wnd: HWND;
    lpVerb: String;
    lpFile: String;
    lpParameters: String;
    lpDirectory: String;
    nShow: Integer;
    hInstApp: THandle;
    lpIDList: DWORD;
    lpClass: String;
    hkeyClass: THandle;
    dwHotKey: DWORD;
    hMonitor: THandle;
    hProcess: THandle;
  end;

  TWin32Point = record
    x: Longint;
    y: Longint;
  end;

  TWin32Msg = record
    hwnd: HWND;
    message: Cardinal;
    wParam: LongWord;
    lParam: Longint;
    time: DWORD;
    pt: TWin32Point;
  end;

var
  CachedUserProfileDir: String;
  CliInstalledAndVerified: Boolean;
  PrepareProgressPage: TOutputMarqueeProgressWizardPage;
  InPrepareExec: Boolean;
  PrepareCancelRequested: Boolean;

function SetEnvironmentVariable(lpName, lpValue: String): Integer;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall setuponly';

function ShellExecuteExW(var lpExecInfo: TShellExecuteInfoW): BOOL;
  external 'ShellExecuteExW@shell32.dll stdcall setuponly';

function WaitForSingleObject(hHandle: THandle; dwMilliseconds: DWORD): DWORD;
  external 'WaitForSingleObject@kernel32.dll stdcall setuponly';

function GetExitCodeProcess(hProcess: THandle; var lpExitCode: DWORD): BOOL;
  external 'GetExitCodeProcess@kernel32.dll stdcall setuponly';

function GetProcessIdWin32(hProcess: THandle): DWORD;
  external 'GetProcessId@kernel32.dll stdcall setuponly';

function CloseHandle(hObject: THandle): BOOL;
  external 'CloseHandle@kernel32.dll stdcall setuponly';

function PeekMessageW(var lpMsg: TWin32Msg; hWnd: HWND; wMsgFilterMin, wMsgFilterMax, wRemoveMsg: Cardinal): BOOL;
  external 'PeekMessageW@user32.dll stdcall setuponly';

function TranslateMessage(const lpMsg: TWin32Msg): BOOL;
  external 'TranslateMessage@user32.dll stdcall setuponly';

function DispatchMessageW(const lpMsg: TWin32Msg): Longint;
  external 'DispatchMessageW@user32.dll stdcall setuponly';

function GetUserProfileDir(Param: String): String;
var
  EnvProfile: String;
  FallbackDir: String;
begin
  if CachedUserProfileDir <> '' then begin
    Result := CachedUserProfileDir;
    Exit;
  end;

  EnvProfile := Trim(GetEnv('USERPROFILE'));
  if EnvProfile <> '' then begin
    CachedUserProfileDir := RemoveBackslashUnlessRoot(ExpandFileName(EnvProfile));
  end else begin
    FallbackDir := ExpandConstant('{localappdata}\..\..');
    CachedUserProfileDir := RemoveBackslashUnlessRoot(ExpandFileName(FallbackDir));
  end;
  Result := CachedUserProfileDir;
end;

function FirstNonEmptyLine(const Lines: TArrayOfString): String;
var
  I: Integer;
  T: String;
begin
  Result := '';
  for I := 0 to GetArrayLength(Lines) - 1 do begin
    T := Trim(Lines[I]);
    if T <> '' then begin
      Result := T;
      Exit;
    end;
  end;
end;

function JoinOutputLines(const Lines: TArrayOfString; MaxTailLines: Integer): String;
var
  Total, StartIdx, I: Integer;
  T: String;
begin
  Result := '';
  Total := GetArrayLength(Lines);
  if Total = 0 then Exit;
  StartIdx := 0;
  if (MaxTailLines > 0) and (Total > MaxTailLines) then
    StartIdx := Total - MaxTailLines;
  for I := StartIdx to Total - 1 do begin
    T := TrimRight(Lines[I]);
    if T <> '' then begin
      if Result <> '' then Result := Result + #13#10;
      Result := Result + T;
    end;
  end;
end;

procedure LogExecOutput(const Prefix: String; const Output: TExecOutput);
var
  I: Integer;
begin
  for I := 0 to GetArrayLength(Output.StdOut) - 1 do
    Log(Prefix + ' [stdout] ' + Output.StdOut[I]);
  for I := 0 to GetArrayLength(Output.StdErr) - 1 do
    Log(Prefix + ' [stderr] ' + Output.StdErr[I]);
end;

function TryParseStrictUInt(const Raw: String; var Value: Integer): Boolean;
var
  I: Integer;
  Ch: Char;
begin
  Result := False;
  if Length(Raw) = 0 then Exit;
  for I := 1 to Length(Raw) do begin
    Ch := Raw[I];
    if (Ch < '0') or (Ch > '9') then Exit;
  end;
  Value := StrToIntDef(Raw, -1);
  Result := Value >= 0;
end;

function ParseStrictNodeVersion(const RawText: String; var Major, Minor, Patch: Integer): Boolean;
var
  Clean: String;
  Parts: TArrayOfString;
begin
  Result := False;
  Clean := Trim(RawText);
  if (Length(Clean) > 0) and ((Clean[1] = 'v') or (Clean[1] = 'V')) then
    Delete(Clean, 1, 1);
  if Clean = '' then Exit;

  Parts := StringSplit(Clean, ['.'], stAll);
  if GetArrayLength(Parts) <> 3 then Exit;

  if not TryParseStrictUInt(Parts[0], Major) then Exit;
  if not TryParseStrictUInt(Parts[1], Minor) then Exit;
  if not TryParseStrictUInt(Parts[2], Patch) then Exit;
  Result := True;
end;

function IsNodeVersionAtLeast(Major, Minor, Patch: Integer): Boolean;
begin
  if Major <> MIN_NODE_MAJOR then
    Result := Major > MIN_NODE_MAJOR
  else if Minor <> MIN_NODE_MINOR then
    Result := Minor > MIN_NODE_MINOR
  else
    Result := Patch >= MIN_NODE_PATCH;
end;

function ParseStrictNpmVersion(const RawText: String): Boolean;
var
  Clean: String;
  Parts: TArrayOfString;
  Dummy: Integer;
begin
  Result := False;
  Clean := Trim(RawText);
  if Clean = '' then Exit;
  Parts := StringSplit(Clean, ['.'], stAll);
  if GetArrayLength(Parts) < 2 then Exit;
  Result := TryParseStrictUInt(Parts[0], Dummy) and TryParseStrictUInt(Parts[1], Dummy);
end;

procedure AbortWithNodePrerequisiteError(const Reason: String);
var
  Msg: String;
  ErrCode: Integer;
begin
  Msg :=
    Reason + #13#10 + #13#10 +
    'Logo Crafter requires Node.js >= 22.12.0 (with npm.cmd on PATH).' + #13#10 +
    'Please install or upgrade Node.js LTS from https://nodejs.org/, restart your terminal/Explorer if needed, and run this installer again.';
  Log('Pre-flight check failed: ' + Reason);
  if not WizardSilent() then begin
    if MsgBox(Msg + #13#10 + #13#10 + 'Would you like to open https://nodejs.org/ in your browser now?', mbError, MB_YESNO) = idYes then
      ShellExec('open', 'https://nodejs.org/', '', '', SW_SHOWNORMAL, ewNoWait, ErrCode);
  end;
end;

function CheckNodeAndNpmPreflight(): Boolean;
var
  CmdExe: String;
  ResultCode: Integer;
  NodeOut, NpmOut: TExecOutput;
  NodeLine, NpmLine: String;
  Major, Minor, Patch: Integer;
begin
  Result := False;
  CmdExe := ExpandConstant('{cmd}');

  if not ExecAndCaptureOutput(CmdExe, '/d /c node -v', '', SW_SHOWNORMAL, ewWaitUntilTerminated, ResultCode, NodeOut) then begin
    AbortWithNodePrerequisiteError('Unable to invoke `node -v`.');
    Exit;
  end;
  LogExecOutput('node -v', NodeOut);
  NodeLine := FirstNonEmptyLine(NodeOut.StdOut);
  if NodeOut.Error or (ResultCode <> 0) or (NodeLine = '') then begin
    AbortWithNodePrerequisiteError('Node.js was not found on PATH (`node -v` failed with exit code ' + IntToStr(ResultCode) + ').');
    Exit;
  end;

  if not ParseStrictNodeVersion(NodeLine, Major, Minor, Patch) then begin
    AbortWithNodePrerequisiteError('Unable to parse Node.js version from `node -v` output: "' + NodeLine + '".');
    Exit;
  end;

  if not IsNodeVersionAtLeast(Major, Minor, Patch) then begin
    AbortWithNodePrerequisiteError('Detected Node.js ' + NodeLine + ', which is older than the required >= v22.12.0.');
    Exit;
  end;
  Log(Format('Pre-flight Node.js check passed: v%d.%d.%d', [Major, Minor, Patch]));

  if not ExecAndCaptureOutput(CmdExe, '/d /c npm.cmd --version', '', SW_SHOWNORMAL, ewWaitUntilTerminated, ResultCode, NpmOut) then begin
    AbortWithNodePrerequisiteError('Unable to invoke `npm.cmd --version`.');
    Exit;
  end;
  LogExecOutput('npm.cmd --version', NpmOut);
  NpmLine := FirstNonEmptyLine(NpmOut.StdOut);
  if NpmOut.Error or (ResultCode <> 0) or (not ParseStrictNpmVersion(NpmLine)) then begin
    AbortWithNodePrerequisiteError('`npm.cmd` was not found or returned an invalid version (exit code ' + IntToStr(ResultCode) + ').');
    Exit;
  end;
  Log('Pre-flight npm.cmd check passed: ' + NpmLine);
  Result := True;
end;

procedure InitializeWizard();
begin
  PrepareProgressPage := CreateOutputMarqueeProgressPage(
    'Installing Logo Crafter CLI',
    'Please wait while Logo Crafter downloads npm dependencies and verifies local CLI readiness.'
  );
  PrepareProgressPage.ProgressBar.Style := npbstMarquee;
  InPrepareExec := False;
  PrepareCancelRequested := False;
end;

procedure CancelButtonClick(CurPageID: Integer; var Cancel, Confirm: Boolean);
begin
  if InPrepareExec then begin
    Cancel := False;
    Confirm := False;
    if PrepareCancelRequested then Exit;
    if WizardSilent() or
       (MsgBox('Logo Crafter is currently installing npm dependencies. Cancel setup now?', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = idYes) then begin
      PrepareCancelRequested := True;
    end;
  end;
end;

function InitializeSetup(): Boolean;
begin
  CliInstalledAndVerified := False;
  InPrepareExec := False;
  PrepareCancelRequested := False;
  Result := CheckNodeAndNpmPreflight();
end;

function NormalizePathEntry(const Raw: String): String;
var
  V: String;
begin
  V := Trim(Raw);
  if (Length(V) >= 2) and (V[1] = '"') and (V[Length(V)] = '"') then
    V := Trim(Copy(V, 2, Length(V) - 2));
  V := RemoveBackslashUnlessRoot(V);
  Result := Lowercase(V);
end;

function PathStringContainsDir(const PathValue, TargetDir: String): Boolean;
var
  Parts: TArrayOfString;
  NormTarget: String;
  I: Integer;
begin
  Result := False;
  if Trim(PathValue) = '' then Exit;
  NormTarget := NormalizePathEntry(TargetDir);
  Parts := StringSplit(PathValue, [';'], stExcludeEmpty);
  for I := 0 to GetArrayLength(Parts) - 1 do begin
    if NormalizePathEntry(Parts[I]) = NormTarget then begin
      Result := True;
      Exit;
    end;
  end;
end;

procedure PrependDirToProcessPath(const TargetDir: String);
var
  CurrentPath: String;
  Ok: Integer;
begin
  CurrentPath := GetEnv('PATH');
  if PathStringContainsDir(CurrentPath, TargetDir) then Exit;
  if Trim(CurrentPath) = '' then
    Ok := SetEnvironmentVariable('PATH', TargetDir)
  else
    Ok := SetEnvironmentVariable('PATH', TargetDir + ';' + CurrentPath);
  Log(Format('PrependDirToProcessPath(%s): SetEnvironmentVariable=%d', [TargetDir, Ok]));
end;

procedure AddDirToUserPath(const TargetDir: String);
var
  OldPath, NewPath, NormTarget, T: String;
  Parts, CleanParts: TArrayOfString;
  Count, I: Integer;
begin
  OldPath := '';
  RegQueryStringValue(HKCU, 'Environment', 'Path', OldPath);
  NormTarget := NormalizePathEntry(TargetDir);

  Parts := StringSplit(OldPath, [';'], stExcludeEmpty);
  SetArrayLength(CleanParts, GetArrayLength(Parts) + 1);
  CleanParts[0] := TargetDir;
  Count := 1;
  for I := 0 to GetArrayLength(Parts) - 1 do begin
    T := Trim(Parts[I]);
    if (T <> '') and (NormalizePathEntry(T) <> NormTarget) then begin
      CleanParts[Count] := T;
      Count := Count + 1;
    end;
  end;
  SetArrayLength(CleanParts, Count);

  NewPath := StringJoin(';', CleanParts);
  if Trim(OldPath) = NewPath then begin
    Log('User PATH already has target prepended: ' + TargetDir);
    Exit;
  end;

  if not RegWriteExpandStringValue(HKCU, 'Environment', 'Path', NewPath) then
    RaiseException('Failed to update HKCU\Environment\Path with ' + TargetDir);
  Log('Prepended to HKCU\Environment\Path: ' + TargetDir);
end;

procedure WarnIfConflictingShimOnPath(const CliPrefixDir: String);
var
  CmdExe, NormCliDir, Line, LineDir, ConflictList, Msg: String;
  ResultCode, I, J, ConflictCount: Integer;
  WhereOut: TExecOutput;
  SeenDirs: TArrayOfString;
  AlreadySeen: Boolean;
begin
  CmdExe := ExpandConstant('{cmd}');
  if not ExecAndCaptureOutput(CmdExe, '/d /c where.exe logocrafter 2>nul', '', SW_HIDE, ewWaitUntilTerminated, ResultCode, WhereOut) then
    Exit;
  if WhereOut.Error or (ResultCode <> 0) then
    Exit;

  NormCliDir := NormalizePathEntry(CliPrefixDir);
  ConflictList := '';
  ConflictCount := 0;
  SetArrayLength(SeenDirs, 0);

  for I := 0 to GetArrayLength(WhereOut.StdOut) - 1 do begin
    Line := Trim(WhereOut.StdOut[I]);
    if Line = '' then Continue;
    LineDir := NormalizePathEntry(ExtractFileDir(Line));
    if (LineDir <> '') and (LineDir <> NormCliDir) then begin
      AlreadySeen := False;
      for J := 0 to GetArrayLength(SeenDirs) - 1 do begin
        if SeenDirs[J] = LineDir then begin
          AlreadySeen := True;
          Break;
        end;
      end;
      if not AlreadySeen then begin
        SetArrayLength(SeenDirs, GetArrayLength(SeenDirs) + 1);
        SeenDirs[GetArrayLength(SeenDirs) - 1] := LineDir;
        ConflictCount := ConflictCount + 1;
        if ConflictCount <= 5 then
          ConflictList := ConflictList + '  - ' + Line + #13#10;
        Log('Detected conflicting logocrafter shim on PATH: ' + Line);
      end;
    end;
  end;

  if (ConflictCount > 0) and (not WizardSilent()) then begin
    Msg :=
      'Warning: Found another `logocrafter` shim on PATH outside this installer:' + #13#10 +
      ConflictList + #13#10 +
      'If that folder is on System PATH (such as C:\nvm4w\nodejs or another global npm prefix), Windows may run the older shim instead of:' + #13#10 +
      '  ' + CliPrefixDir + '\logocrafter.cmd' + #13#10 + #13#10 +
      'Recommended: run `npm uninstall -g @logo-crafter/cli` in a terminal to remove the older global shim.';
    MsgBox(Msg, mbInformation, MB_OK);
  end;
end;

procedure RemoveDirFromUserPath(const TargetDir: String);
var
  OldPath, NewPath, NormTarget, T: String;
  Parts, Kept: TArrayOfString;
  I, KeptCount: Integer;
  RemovedAny: Boolean;
begin
  if not RegQueryStringValue(HKCU, 'Environment', 'Path', OldPath) then Exit;
  if Trim(OldPath) = '' then Exit;

  NormTarget := NormalizePathEntry(TargetDir);
  Parts := StringSplit(OldPath, [';'], stExcludeEmpty);
  SetArrayLength(Kept, GetArrayLength(Parts));
  KeptCount := 0;
  RemovedAny := False;

  for I := 0 to GetArrayLength(Parts) - 1 do begin
    T := Trim(Parts[I]);
    if T = '' then Continue;
    if NormalizePathEntry(T) = NormTarget then begin
      RemovedAny := True;
    end else begin
      Kept[KeptCount] := T;
      KeptCount := KeptCount + 1;
    end;
  end;

  if not RemovedAny then Exit;

  if KeptCount = 0 then begin
    RegDeleteValue(HKCU, 'Environment', 'Path');
    Log('Removed last entry from HKCU\Environment\Path: ' + TargetDir);
  end else begin
    SetArrayLength(Kept, KeptCount);
    NewPath := StringJoin(';', Kept);
    RegWriteExpandStringValue(HKCU, 'Environment', 'Path', NewPath);
    Log('Removed from HKCU\Environment\Path: ' + TargetDir);
  end;
end;

procedure PumpWindowsMessages();
var
  Msg: TWin32Msg;
begin
  while PeekMessageW(Msg, 0, 0, 0, PM_REMOVE) do begin
    TranslateMessage(Msg);
    DispatchMessageW(Msg);
  end;
end;

procedure KillProcessTreeByPid(const Pid: DWORD);
var
  TaskkillOut: TExecOutput;
  DummyCode: Integer;
begin
  if Pid = 0 then Exit;
  ExecAndCaptureOutput(
    ExpandConstant('{sys}\taskkill.exe'),
    '/PID ' + IntToStr(Pid) + ' /T /F',
    '',
    SW_HIDE,
    ewWaitUntilTerminated,
    DummyCode,
    TaskkillOut
  );
end;

function JoinLogFileTail(const LogFilePath: String; MaxTailLines: Integer): String;
var
  Lines: TArrayOfString;
begin
  Result := '';
  if not FileExists(LogFilePath) then Exit;
  if LoadStringsFromFile(LogFilePath, Lines) then
    Result := JoinOutputLines(Lines, MaxTailLines);
end;

procedure LogTempOutputFile(const Prefix, LogFilePath: String);
var
  Lines: TArrayOfString;
  I: Integer;
begin
  if not FileExists(LogFilePath) then Exit;
  if LoadStringsFromFile(LogFilePath, Lines) then begin
    for I := 0 to GetArrayLength(Lines) - 1 do
      Log(Prefix + ' ' + Lines[I]);
  end;
end;

function RunCmdAsyncWithMessagePump(
  const InnerCommandLine, LogFilePath, StatusText, SubText: String;
  var ExitCode: DWORD;
  var WasCancelled: Boolean
): Boolean;
var
  ExecInfo: TShellExecuteInfoW;
  WaitRes, ChildPid: DWORD;
  ShowUi: Boolean;
begin
  Result := False;
  ExitCode := 1;
  WasCancelled := False;
  DeleteFile(LogFilePath);

  ShowUi := (not WizardSilent()) and (PrepareProgressPage <> nil);
  if ShowUi then begin
    PrepareProgressPage.SetText(StatusText, SubText);
    PrepareProgressPage.Animate;
  end;

  ExecInfo.cbSize := SizeOf(ExecInfo);
  ExecInfo.fMask := SEE_MASK_NOCLOSEPROCESS or SEE_MASK_FLAG_NO_UI;
  ExecInfo.Wnd := 0;
  ExecInfo.lpVerb := 'open';
  ExecInfo.lpFile := ExpandConstant('{cmd}');
  ExecInfo.lpParameters := '/d /c "' + InnerCommandLine + ' > "' + LogFilePath + '" 2>&1"';
  ExecInfo.lpDirectory := '';
  ExecInfo.nShow := SW_HIDE;
  ExecInfo.hInstApp := 0;
  ExecInfo.lpIDList := 0;
  ExecInfo.lpClass := '';
  ExecInfo.hkeyClass := 0;
  ExecInfo.dwHotKey := 0;
  ExecInfo.hMonitor := 0;
  ExecInfo.hProcess := 0;

  if not ShellExecuteExW(ExecInfo) then begin
    Log('ShellExecuteExW failed for: ' + ExecInfo.lpFile + ' ' + ExecInfo.lpParameters);
    Exit;
  end;

  if ExecInfo.hProcess = 0 then begin
    Log('ShellExecuteExW returned zero hProcess.');
    Exit;
  end;

  try
    repeat
      WaitRes := WaitForSingleObject(ExecInfo.hProcess, 50);
      if ShowUi then
        PrepareProgressPage.Animate;
      PumpWindowsMessages();
    until (WaitRes <> WAIT_TIMEOUT) or PrepareCancelRequested;

    if PrepareCancelRequested then begin
      WasCancelled := True;
      if WaitRes = WAIT_TIMEOUT then begin
        ChildPid := GetProcessIdWin32(ExecInfo.hProcess);
        Log('User cancelled during async command; terminating PID tree ' + IntToStr(ChildPid));
        KillProcessTreeByPid(ChildPid);
        WaitForSingleObject(ExecInfo.hProcess, 3000);
      end;
    end else begin
      if not GetExitCodeProcess(ExecInfo.hProcess, ExitCode) then
        ExitCode := 1;
      Result := (WaitRes = WAIT_OBJECT_0);
    end;
  finally
    CloseHandle(ExecInfo.hProcess);
  end;
end;

function FailPrepare(const Msg: String): String;
begin
  Log('PrepareToInstall failed: ' + Msg);
  if WizardSilent() then
    Abort;
  Result := Msg;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  CliPrefixDir, TgzPath, DetailText, CheckScript, CliCmdPath, NpmLogPath, CheckLogPath, InnerCmd: String;
  ExitCode: DWORD;
  ExecOk, WasCancelled, ShowUi: Boolean;
begin
  Result := '';
  NeedsRestart := False;

  CliPrefixDir := ExpandConstant('{app}\cli');
  CliCmdPath := CliPrefixDir + '\logocrafter.cmd';
  TgzPath := ExpandConstant('{tmp}\{#CliTarballName}');
  NpmLogPath := ExpandConstant('{tmp}\logo-crafter-npm-install.log');
  CheckLogPath := ExpandConstant('{tmp}\logo-crafter-check-tool.log');

  try
    ExtractTemporaryFile('{#CliTarballName}');
  except
    Result := FailPrepare('Failed to extract staged CLI package ({#CliTarballName}): ' + GetExceptionMessage);
    Exit;
  end;

  DelTree(CliPrefixDir, True, True, True);
  if not ForceDirectories(CliPrefixDir) then begin
    DeleteFile(TgzPath);
    Result := FailPrepare('Failed to create CLI installation directory: ' + CliPrefixDir);
    Exit;
  end;

  CheckScript := ExpandConstant('{tmp}\check-tool.mjs');
  try
    ExtractTemporaryFile('check-tool.mjs');
  except
    DeleteFile(TgzPath);
    DelTree(CliPrefixDir, True, True, True);
    Result := FailPrepare('Failed to extract verification helper (check-tool.mjs): ' + GetExceptionMessage);
    Exit;
  end;

  ShowUi := (not WizardSilent()) and (PrepareProgressPage <> nil);
  PrepareCancelRequested := False;
  InPrepareExec := True;

  if ShowUi then begin
    PrepareProgressPage.Show;
    WizardForm.CancelButton.Enabled := True;
  end;

  try
    InnerCmd := 'npm.cmd install -g --prefix "' + CliPrefixDir + '" "' + TgzPath + '" --omit=dev --no-audit --no-fund';
    Log('Running async: ' + InnerCmd);

    ExecOk := RunCmdAsyncWithMessagePump(
      InnerCmd,
      NpmLogPath,
      'Installing npm dependencies...',
      'Downloading and installing @logo-crafter/cli into ' + CliPrefixDir + ' (may take 15-45 seconds)...',
      ExitCode,
      WasCancelled
    );
    DeleteFile(TgzPath);
    LogTempOutputFile('npm-install', NpmLogPath);
    DetailText := JoinLogFileTail(NpmLogPath, 8);
    DeleteFile(NpmLogPath);

    if WasCancelled then begin
      DeleteFile(CheckScript);
      DelTree(CliPrefixDir, True, True, True);
      Result := FailPrepare('Setup was cancelled during npm dependency installation.');
      Exit;
    end;

    if (not ExecOk) or (ExitCode <> 0) or (not FileExists(CliCmdPath)) then begin
      DeleteFile(CheckScript);
      DelTree(CliPrefixDir, True, True, True);
      DetailText :=
        'Failed to install @logo-crafter/cli using npm.cmd (exit code ' + IntToStr(ExitCode) + ').' + #13#10 +
        'Verify internet connectivity and npm registry access (for runtime dependencies such as sharp), then run Setup again.' + #13#10 + #13#10 +
        DetailText;
      Result := FailPrepare(TrimRight(DetailText));
      Exit;
    end;

    PrependDirToProcessPath(CliPrefixDir);

    InnerCmd := 'node "' + CheckScript + '" --mode local --cli-path "' + CliCmdPath + '" --json';
    Log('Running async: ' + InnerCmd);

    ExecOk := RunCmdAsyncWithMessagePump(
      InnerCmd,
      CheckLogPath,
      'Verifying CLI & Skill readiness...',
      'Running local offline pre-flight check (check-tool.mjs)...',
      ExitCode,
      WasCancelled
    );
    DeleteFile(CheckScript);
    LogTempOutputFile('check-tool', CheckLogPath);
    DetailText := JoinLogFileTail(CheckLogPath, 6);
    DeleteFile(CheckLogPath);

    if WasCancelled then begin
      DelTree(CliPrefixDir, True, True, True);
      Result := FailPrepare('Setup was cancelled during post-install verification.');
      Exit;
    end;

    if (not ExecOk) or (ExitCode <> 0) then begin
      DelTree(CliPrefixDir, True, True, True);
      DetailText :=
        'Post-install verification (`check-tool.mjs --mode local --json`) failed with exit code ' + IntToStr(ExitCode) + '.' + #13#10 + #13#10 +
        DetailText;
      Result := FailPrepare(TrimRight(DetailText));
      Exit;
    end;

    CliInstalledAndVerified := True;
  finally
    InPrepareExec := False;
    if ShowUi then
      PrepareProgressPage.Hide;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then begin
    // Clear prior task registry entries on upgrade so deselected tasks are not tracked for uninstall
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\LogoCrafter\Installer');
  end else if CurStep = ssPostInstall then begin
    if CliInstalledAndVerified then begin
      AddDirToUserPath(ExpandConstant('{app}\cli'));
      WarnIfConflictingShimOnPath(ExpandConstant('{app}\cli'));
    end;
  end;
end;

function EndsWithLogoCrafterSkillDir(const PathStr: String): Boolean;
var
  Norm: String;
  Suffix: String;
begin
  Norm := Lowercase(RemoveBackslashUnlessRoot(Trim(PathStr)));
  Suffix := '\logo-crafter';
  Result := (Length(Norm) > Length(Suffix)) and
            (Copy(Norm, Length(Norm) - Length(Suffix) + 1, Length(Suffix)) = Suffix);
end;

procedure CleanupTrackedSkillDir(const ValueName: String);
var
  SkillDir: String;
begin
  if RegQueryStringValue(HKCU, 'Software\LogoCrafter\Installer', ValueName, SkillDir) then begin
    if EndsWithLogoCrafterSkillDir(SkillDir) and DirExists(SkillDir) then begin
      DelTree(SkillDir, True, True, True);
      Log('Removed tracked global Skill folder: ' + SkillDir);
    end;
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  CliPrefixDir: String;
begin
  if CurUninstallStep = usUninstall then begin
    if not RegQueryStringValue(HKCU, 'Software\LogoCrafter\Installer', 'CliPrefixDir', CliPrefixDir) then
      CliPrefixDir := ExpandConstant('{app}\cli');
    if Trim(CliPrefixDir) <> '' then
      RemoveDirFromUserPath(CliPrefixDir);

    CleanupTrackedSkillDir('SkillPathCodex');
    CleanupTrackedSkillDir('SkillPathAntigravity');
    CleanupTrackedSkillDir('SkillPathClaude');
  end;
end;
