import { lstat, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fail } from './errors.js';
import { safeDir, localPath } from './files.js';
import { execute } from './process.js';

const deny = () =>
  fail(
    'PERM',
    'Evidence directory is not private',
    'Select a new --home on a local disk or restrict its permissions to your account.',
  );
const windowsAcl = String.raw`
$ErrorActionPreference='Stop'
$p=$env:FZ_PRIVATE_DIRECTORY
if ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 2 }
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed=@($sid,'S-1-5-18','S-1-5-32-544')
$acl=Get-Acl -LiteralPath $p
if ($env:FZ_CREATED -eq 'yes') {
  $acl.SetAccessRuleProtection($true,$false)
  foreach ($who in $allowed) {
    $rule=[System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]::new($who),'FullControl','ContainerInherit,ObjectInherit','None','Allow')
    $acl.SetAccessRule($rule)
  }
  Set-Acl -LiteralPath $p -AclObject $acl
  $acl=Get-Acl -LiteralPath $p
}
if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 3 }
$mine=$false
foreach ($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { exit 4 }
  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -eq $sid) { $mine=$true }
}
if (!$mine) { exit 5 }
`;

/** Harden only a directory exclusively created by this invocation. Existing access is checked, never silently changed. */
export async function privateHome(path: string) {
  const home = localPath(path);
  await mkdir(dirname(home), { recursive: true, mode: 0o700 });
  await safeDir(dirname(home));
  let created = false;
  try {
    await mkdir(home, { mode: 0o700 });
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return deny();
  }
  await safeDir(home);
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot;
    if (!root) return deny();
    const ps = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const result = await execute(ps, ['-NoProfile', '-NonInteractive', '-Command', windowsAcl], {
      timeout: 90000,
      maxBytes: 1024,
      allowNonzero: true,
      variables: { FZ_PRIVATE_DIRECTORY: home, FZ_CREATED: created ? 'yes' : 'no' },
    });
    if (result.code !== 0) return deny();
  } else {
    const stat = await lstat(home);
    if (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) return deny();
  }
  return home;
}
