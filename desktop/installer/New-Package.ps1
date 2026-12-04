# Assemble a per-user MSI using Windows Installer and MakeCab, both included with Windows.
param(
    [Parameter(Mandatory)] [string] $Payload,
    [Parameter(Mandatory)] [string] $Work,
    [Parameter(Mandatory)] [string] $Msi,
    [Parameter(Mandatory)] [version] $Version
)
$ErrorActionPreference = 'Stop'
$msiEngine = New-Object -ComObject WindowsInstaller.Installer
# Explicit IDispatch works with Windows PowerShell and PowerShell 7.
function Call($obj, $name, [object[]]$arguments) {
    $obj.GetType().InvokeMember($name, 'InvokeMethod', $null, $obj, $arguments)
}
function Set-Field($obj, $name, [object[]]$arguments) {
    $null = $obj.GetType().InvokeMember($name, 'SetProperty', $null, $obj, $arguments)
}
function New-GuidFor([string]$name) {
    $bytes = [Text.Encoding]::UTF8.GetBytes('LabPulse.Windows.Desktop/v1/' + $name.ToLowerInvariant())
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $digest = $hash.ComputeHash($bytes) } finally { $hash.Dispose() }
    $guid = New-Object guid (,[byte[]]$digest[0..15])
    $guid.ToString('B').ToUpperInvariant()
}
function New-Table($name, $columns, $types, $keys) {
    # Import the standard three-line MSI table header, then insert Unicode rows using MSI records.
    $lines = ($columns -join "`t"),($types -join "`t"),($name + "`t" + ($keys -join "`t"))
    [IO.File]::WriteAllLines((Join-Path $Work "$name.idt"), $lines, [Text.Encoding]::ASCII)
    $null = Call $db Import @($Work, "$name.idt")
}
function Add-Row($table, [object[]]$values) {
    $view = $views[$table]
    if (!$view) {
        $view = Call $db OpenView @("SELECT * FROM ``$table``")
        $null = Call $view Execute @()
        $views[$table] = $view
    }
    $record = Call $msiEngine CreateRecord @($values.Count)
    try {
        for ($i = 0; $i -lt $values.Count; $i++) {
            if ($null -eq $values[$i]) { continue }
            if ($values[$i] -is [int]) { Set-Field $record IntegerData @(($i+1),$values[$i]) }
            else { Set-Field $record StringData @(($i+1),[string]$values[$i]) }
        }
        $null = Call $view Modify @(1,$record)
    } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($record) }
}
function Add-Stream($table,$id,$file) {
    $view = Call $db OpenView @("INSERT INTO ``$table`` (``Name``, ``Data``) VALUES (?, ?)")
    $record = Call $msiEngine CreateRecord @(2)
    try {
        Set-Field $record StringData @(1,$id)
        $null = Call $record SetStream @(2,[string]$file)
        $null = Call $view Execute @($record)
    } finally {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($record)
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($view)
    }
}
$db = Call $msiEngine OpenDatabase @($Msi,3)
$views = @{}
try {
    # Code page 936 preserves the Chinese template filename from the portable product.
    [IO.File]::WriteAllText((Join-Path $Work 'codepage.idt'), "`r`n`r`n936`t_ForceCodepage`r`n", [Text.Encoding]::ASCII)
    $null = Call $db Import @($Work, 'codepage.idt')
    New-Table Property @('Property','Value') @('s72','l0') @('Property')
    New-Table Directory @('Directory','Directory_Parent','DefaultDir') @('s72','S72','l255') @('Directory')
    New-Table Component @('Component','ComponentId','Directory_','Attributes','Condition','KeyPath') @('s72','S38','s72','i2','S255','S72') @('Component')
    New-Table File @('File','Component_','FileName','FileSize','Version','Language','Attributes','Sequence') @('s72','s72','l255','i4','S72','S20','I2','i4') @('File')
    New-Table Feature @('Feature','Feature_Parent','Title','Description','Display','Level','Directory_','Attributes') @('s38','S38','L64','L255','I2','i2','S72','i2') @('Feature')
    New-Table FeatureComponents @('Feature_','Component_') @('s38','s72') @('Feature_','Component_')
    New-Table Registry @('Registry','Root','Key','Name','Value','Component_') @('s72','i2','l255','L255','L0','s72') @('Registry')
    New-Table Shortcut @('Shortcut','Directory_','Name','Component_','Target','Arguments','Description','Hotkey','Icon_','IconIndex','ShowCmd','WkDir') @('s72','s72','l128','s72','s72','S255','L255','I2','S72','I2','I2','S72') @('Shortcut')
    New-Table Media @('DiskId','LastSequence','DiskPrompt','Cabinet','VolumeLabel','Source') @('i2','i4','L64','S255','S32','S72') @('DiskId')
    New-Table Icon @('Name','Data') @('s72','v0') @('Name')
    New-Table Upgrade @('UpgradeCode','VersionMin','VersionMax','Language','Attributes','Remove','ActionProperty') @('s38','S20','S20','S255','i4','S255','s72') @('UpgradeCode','VersionMin','VersionMax','Language','Attributes')
    New-Table LaunchCondition @('Condition','Description') @('s255','l255') @('Condition')
    foreach ($table in 'InstallExecuteSequence','AdminExecuteSequence') {
        New-Table $table @('Action','Condition','Sequence') @('s72','S255','I2') @('Action')
    }
    $upgrade = New-GuidFor 'upgrade'
    $props = @{
        ProductCode=(New-GuidFor "product/$Version"); ProductName='LabPulse'; ProductLanguage='1033'
        Manufacturer='LabPulse'; ProductVersion=$Version.ToString(); UpgradeCode=$upgrade
        LIMITUI='1'; ARPNOMODIFY='1'; ARPPRODUCTICON='LabPulse.exe'; SecureCustomProperties='PREVIOUSVERSION;NEWERVERSION'
    }
    foreach ($name in $props.Keys) { Add-Row Property @($name,$props[$name]) }
    Add-Row Upgrade @($upgrade,$null,$Version.ToString(),$null,0,$null,'PREVIOUSVERSION')
    Add-Row Upgrade @($upgrade,$Version.ToString(),$null,$null,2,$null,'NEWERVERSION')
    Add-Row LaunchCondition @('Installed OR NOT NEWERVERSION','A newer version of LabPulse is already installed.')
    Add-Row Directory @('TARGETDIR',$null,'SourceDir')
    foreach ($folder in 'LocalAppDataFolder','ProgramMenuFolder','DesktopFolder') { Add-Row Directory @($folder,'TARGETDIR','.') }
    Add-Row Directory @('UserPrograms','LocalAppDataFolder','Programs')
    Add-Row Directory @('INSTALLDIR','UserPrograms','LabPulse')
    Add-Row Feature @('Application',$null,'LabPulse',$null,1,1,'INSTALLDIR',0)

    $prefix = $Payload.TrimEnd('\') + '\'
    $dirs = @{''='INSTALLDIR'}
    foreach ($folder in (Get-ChildItem -LiteralPath $Payload -Directory -Recurse -Force | Sort-Object FullName)) {
        $relative = $folder.FullName.Substring($prefix.Length)
        $parent = [string][IO.Path]::GetDirectoryName($relative)
        $id = 'D{0:D5}' -f $dirs.Count
        Add-Row Directory @($id,$dirs[$parent],("$id|" + $folder.Name))
        $dirs[$relative] = $id
    }
    $cabSource = Join-Path $Work 'cabfiles'
    $null = New-Item -ItemType Directory -Path $cabSource
    $ddf = [Collections.Generic.List[string]]::new()
    foreach ($line in '.OPTION EXPLICIT','.Set CabinetNameTemplate=payload.cab','.Set DiskDirectoryTemplate=.','.Set MaxDiskSize=0','.Set Cabinet=ON','.Set Compress=ON','.Set CompressionType=MSZIP','.Set UniqueFiles=ON') { $ddf.Add($line) }
    $index = 0
    foreach ($file in (Get-ChildItem -LiteralPath $Payload -File -Recurse -Force | Sort-Object FullName)) {
        $index++
        $relative = $file.FullName.Substring($prefix.Length)
        $id = 'F{0:D5}' -f $index
        $component = 'C' + $id
        $reg = 'R' + $id
        $parent = [string][IO.Path]::GetDirectoryName($relative)
        # Each per-user component has its own HKCU marker as its MSI key path.
        Add-Row Component @($component,(New-GuidFor "file/$relative"),$dirs[$parent],260,$null,$reg)
        Add-Row Registry @($reg,1,'Software\LabPulse\Installer\Files',$relative,'1',$component)
        Add-Row FeatureComponents @('Application',$component)
        Add-Row File @($id,$component,("$id|" + $file.Name),[int]$file.Length,$null,$null,16384,$index)
        if ($relative -eq 'LabPulse.exe') {
            foreach ($shortcut in 'DesktopFolder','ProgramMenuFolder') {
                Add-Row Shortcut @(('Link'+$shortcut),$shortcut,'LabPulse',$component,("[#$id]"),$null,'LabPulse',$null,$null,$null,1,'INSTALLDIR')
            }
            Add-Stream Icon 'LabPulse.exe' $file.FullName
        }
        # ASCII cabinet aliases work regardless of the user's profile or resource filenames.
        $aliasPath = Join-Path $cabSource $id
        try { $null = New-Item -ItemType HardLink -Path $aliasPath -Target $file.FullName -ErrorAction Stop }
        catch { Copy-Item -LiteralPath $file.FullName -Destination $aliasPath }
        $ddf.Add("cabfiles\$id $id")
    }
    [IO.File]::WriteAllLines((Join-Path $Work 'payload.ddf'),$ddf,[Text.Encoding]::ASCII)
    Push-Location -LiteralPath $Work
    try {
        $log = & makecab.exe /F payload.ddf 2>&1
        if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath 'payload.cab')) { throw "MakeCab failed. $log" }
    } finally { Pop-Location }
    Add-Row Media @(1,$index,$null,'#payload.cab',$null,$null)
    Add-Stream _Streams 'payload.cab' (Join-Path $Work 'payload.cab')

    $sequence = [ordered]@{
        FindRelatedProducts=25; LaunchConditions=100; ValidateProductID=700; CostInitialize=800; FileCost=900; CostFinalize=1000
        InstallValidate=1400; InstallInitialize=1500; RemoveExistingProducts=1501; ProcessComponents=1600
        UnpublishFeatures=1800; RemoveRegistryValues=2600; RemoveShortcuts=3200; RemoveFiles=3500
        InstallFiles=4000; CreateShortcuts=4500; WriteRegistryValues=5000; RegisterUser=6000
        RegisterProduct=6100; PublishFeatures=6300; PublishProduct=6400; InstallFinalize=6600
    }
    foreach ($item in $sequence.GetEnumerator()) { Add-Row InstallExecuteSequence @($item.Key,$null,$item.Value) }
    foreach ($action in 'CostInitialize','FileCost','CostFinalize','InstallValidate','InstallInitialize','InstallFiles','InstallFinalize') {
        Add-Row AdminExecuteSequence @($action,$null,$sequence[$action])
    }
    $summary = $db.GetType().InvokeMember('SummaryInformation','GetProperty',$null,$db,@(12))
    try {
        $summaryProps = @{2='Installation Database';3='LabPulse';4='LabPulse';7='x64;1033';9=[guid]::NewGuid().ToString('B').ToUpperInvariant();14=500;15=10}
        foreach ($key in $summaryProps.Keys) { Set-Field $summary Property @($key,$summaryProps[$key]) }
        $null = Call $summary Persist @()
    } finally { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($summary) }
    $null = Call $db Commit @()
} finally {
    foreach ($view in $views.Values) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($view) }
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($db)
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($msiEngine)
}
