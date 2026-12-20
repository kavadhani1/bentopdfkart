' BentoPDFKart Launcher
' Opens loading splash in Edge (app mode) immediately,
' and starts serve.mjs silently in the background if port 49163 is not already listening.

Dim oShell, oFSO, projectDir, port, splashPath, nodeExe, portInUse, serverCmd, edgeCmd

Set oShell = CreateObject("WScript.Shell")
Set oFSO   = CreateObject("Scripting.FileSystemObject")
projectDir = oFSO.GetParentFolderName(WScript.ScriptFullName)
port       = "49163"
splashPath = projectDir & "\loading.html"

nodeExe = oShell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe")
If Not oFSO.FileExists(nodeExe) Then
  nodeExe = "node"
End If

' Guard: skip starting a duplicate server if port is already listening
portInUse = (oShell.Run("cmd /c netstat -an | find "":" & port & " "" | find ""LISTENING""", 0, True) = 0)

If Not portInUse Then
  serverCmd = "cmd /c cd /d """ & projectDir & """ && """ & nodeExe & """ """ & projectDir & "\serve.mjs"""
  oShell.Run serverCmd, 0, False
End If

' Open Edge standalone window immediately (1 = normal focused window)
edgeCmd = "msedge --app=file:///" & Replace(splashPath, "\", "/") & " --new-window"
oShell.Run edgeCmd, 1, False

Set oFSO = Nothing
Set oShell = Nothing
