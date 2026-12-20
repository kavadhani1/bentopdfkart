' BentoPDFKart Server Auto-Start
' Runs silently at login via Windows Startup folder. Starts serve.mjs on port 49163 if not already running.

Dim oShell, oFSO, projectDir, port, nodeExe, portInUse, serverCmd

Set oShell = CreateObject("WScript.Shell")
Set oFSO   = CreateObject("Scripting.FileSystemObject")
projectDir = oFSO.GetParentFolderName(WScript.ScriptFullName)
port       = "49163"

nodeExe = oShell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
If Not oFSO.FileExists(nodeExe) Then
  nodeExe = "node"
End If

portInUse = (oShell.Run("cmd /c netstat -an | find "":" & port & " "" | find ""LISTENING""", 0, True) = 0)

If Not portInUse Then
  serverCmd = "cmd /c cd /d """ & projectDir & """ && """ & nodeExe & """ """ & projectDir & "\serve.mjs"""
  oShell.Run serverCmd, 0, False
End If

Set oFSO = Nothing
Set oShell = Nothing
