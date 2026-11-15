# Inspect the installed official NuGet implementation without compilation,
# restore, network or executing customer code. Metadata/IL only.
param([string]$Sdk = 'C:\Program Files\dotnet\sdk\9.0.318')
$ErrorActionPreference = 'Stop'
$taskTools = Join-Path $Sdk 'Sdks\Microsoft.NET.Sdk\tools\net472'
$taskUnsafe = [Reflection.Assembly]::LoadFrom((Join-Path $taskTools 'System.Runtime.CompilerServices.Unsafe.dll'))
[AppDomain]::CurrentDomain.add_AssemblyResolve({param($taskSender, $taskEvent)
    if ($taskEvent.Name -like 'System.Runtime.CompilerServices.Unsafe,*') { return $taskUnsafe }
})
foreach ($taskDll in @('System.Memory','System.Collections.Immutable','System.Reflection.Metadata')) {
    [void][Reflection.Assembly]::LoadFrom((Join-Path $taskTools "$taskDll.dll"))
}
$taskOpcodes = @{}
[Reflection.Emit.OpCodes].GetFields() | ForEach-Object {
    $taskOp = $_.GetValue($null); $taskOpcodes[([int]$taskOp.Value -band 65535)] = $taskOp
}
foreach ($taskDll in @('NuGet.Commands','NuGet.DependencyResolver.Core','NuGet.ProjectModel')) {
    $taskStream = [IO.File]::OpenRead((Join-Path $Sdk "$taskDll.dll"))
    $taskPe = [System.Reflection.PortableExecutable.PEReader]::new($taskStream)
    try {
        $taskMd = [System.Reflection.Metadata.PEReaderExtensions]::GetMetadataReader($taskPe)
        function taskTokenName([int]$taskToken) {
            $taskHandle = [System.Reflection.Metadata.Ecma335.MetadataTokens]::EntityHandle($taskToken)
            switch ($taskHandle.Kind.ToString()) {
                'MemberReference' { $taskMember = $taskMd.GetMemberReference($taskHandle); return $taskMd.GetString($taskMember.Name) }
                'MethodDefinition' { $taskMember = $taskMd.GetMethodDefinition($taskHandle); return $taskMd.GetString($taskMember.Name) }
                'FieldDefinition' { $taskMember = $taskMd.GetFieldDefinition($taskHandle); return $taskMd.GetString($taskMember.Name) }
                'TypeDefinition' { $taskMember = $taskMd.GetTypeDefinition($taskHandle); return $taskMd.GetString($taskMember.Name) }
                'TypeReference' { $taskMember = $taskMd.GetTypeReference($taskHandle); return $taskMd.GetString($taskMember.Name) }
                'MethodSpecification' { $taskMember = $taskMd.GetMethodSpecification($taskHandle); return taskTokenName ([System.Reflection.Metadata.Ecma335.MetadataTokens]::GetToken($taskMember.Method)) }
                default { return ('0x{0:x8}' -f $taskToken) }
            }
        }
        foreach ($taskTh in $taskMd.TypeDefinitions) {
            $taskType = $taskMd.GetTypeDefinition($taskTh); $taskName = $taskMd.GetString($taskType.Name)
            if ($taskName -notmatch '^(IncludeFlagUtils|MSBuildRestoreUtility|RemoteDependencyProvider|DependencyNode|LockFileBuilder|LockFileUtils)$') { continue }
            foreach ($taskMh in $taskType.GetMethods()) {
                $taskMethod = $taskMd.GetMethodDefinition($taskMh); $taskMn = $taskMd.GetString($taskMethod.Name)
                if ($taskMn -notmatch 'FlattenDependencyTypes|GetDependencyType|IncludeFlag|ApplyIncludeFlags|GetDependencies|Exclude|Placeholder|ClearIfExists|CreateEmptyItem|GroupHasNonEmptyItems') { continue }
                "$taskDll $taskName.$taskMn"
                if (!$taskMethod.RelativeVirtualAddress) { continue }
                $taskIl = [System.Reflection.Metadata.PEReaderExtensions]::GetMethodBody($taskPe,$taskMethod.RelativeVirtualAddress).GetILBytes()
                $taskOffset = 0
                while ($taskOffset -lt $taskIl.Length) {
                    $taskAt = $taskOffset; $taskCode = [int]$taskIl[$taskOffset++]; $taskOperand = ''
                    if ($taskCode -eq 254) { $taskCode = [int](65024 + [int]$taskIl[$taskOffset++]) }
                    $taskOp = $taskOpcodes[$taskCode]
                    if ($null -eq $taskOp) { throw "UNKNOWN_OPCODE=$taskCode OFFSET=$taskAt" }
                    switch ($taskOp.OperandType.ToString()) {
                        'InlineNone' {}
                        'ShortInlineI' { $taskOperand = [int]$taskIl[$taskOffset++]; if ($taskOperand -gt 127) { $taskOperand -= 256 } }
                        'ShortInlineVar' { $taskOperand = [int]$taskIl[$taskOffset++] }
                        'InlineVar' { $taskOperand = [BitConverter]::ToUInt16($taskIl,$taskOffset); $taskOffset += 2 }
                        'ShortInlineBrTarget' { $taskOperand = [int]$taskIl[$taskOffset++]; if ($taskOperand -gt 127) { $taskOperand -= 256 }; $taskOperand += $taskOffset }
                        'InlineBrTarget' { $taskOperand = [BitConverter]::ToInt32($taskIl,$taskOffset); $taskOffset += 4; $taskOperand += $taskOffset }
                        'InlineI' { $taskOperand = [BitConverter]::ToInt32($taskIl,$taskOffset); $taskOffset += 4 }
                        'InlineI8' { $taskOperand = [BitConverter]::ToInt64($taskIl,$taskOffset); $taskOffset += 8 }
                        'ShortInlineR' { $taskOperand = [BitConverter]::ToSingle($taskIl,$taskOffset); $taskOffset += 4 }
                        'InlineR' { $taskOperand = [BitConverter]::ToDouble($taskIl,$taskOffset); $taskOffset += 8 }
                        'InlineSwitch' { $taskCount = [BitConverter]::ToInt32($taskIl,$taskOffset); $taskOffset += 4 + 4 * $taskCount; $taskOperand = "targets=$taskCount" }
                        'InlineString' { $taskToken = [BitConverter]::ToInt32($taskIl,$taskOffset); $taskOffset += 4; $taskOperand = $taskMd.GetUserString([System.Reflection.Metadata.Ecma335.MetadataTokens]::UserStringHandle($taskToken -band 16777215)) }
                        default { $taskToken = [BitConverter]::ToInt32($taskIl,$taskOffset); $taskOffset += 4; $taskOperand = taskTokenName $taskToken }
                    }
                    '{0:x4} {1} {2}' -f $taskAt, $taskOp.Name, $taskOperand
                }
            }
        }
    } finally { $taskPe.Dispose(); $taskStream.Dispose() }
}
