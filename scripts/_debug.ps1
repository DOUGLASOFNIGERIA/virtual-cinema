try {
  & "$PSScriptRoot\db-up.ps1"
} catch {
  Write-Host ("LINE " + $_.InvocationInfo.ScriptLineNumber + " :: " + $_.InvocationInfo.Line)
  Write-Host ($_.Exception.GetType().FullName + " :: " + $_.Exception.Message)
}
