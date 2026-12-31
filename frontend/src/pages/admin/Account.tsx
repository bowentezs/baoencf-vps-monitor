import { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Dialog,
  Flex,
  Heading,
  SegmentedControl,
  Tabs,
  Text,
  TextField,
} from '@radix-ui/themes';
import {
  Check,
  Copy,
  Download,
  Fingerprint,
  KeyRound,
  Pencil,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  ShieldOff,
  Trash2,
  User,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { toast } from 'sonner';
import { useApi, useAuth } from '../../contexts/AuthContext';
import { downloadRecoveryCodes, formatRecoveryCodesText, normalizeMfaCode, requestMfaStepUp } from '../../utils/mfa';
import { passkeyErrorMessage, passkeySupported, startRegistration } from '../../utils/passkeys';

type AccountTab = 'username' | 'password' | 'security';

type MfaStatus = {
  enabled: boolean;
  enabled_at: string | null;
  recovery_codes_remaining: number;
};

type MfaSetup = {
  setup_token: string;
  secret: string;
  uri: string;
};

type PasskeySummary = {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
  transports?: string[];
};

type PasskeyDevicePreference = 'auto' | 'localDevice' | 'remoteDevice' | 'securityKey';

export default function AdminAccount() {
  const apiFetch = useApi();
  const { user, updateUser } = useAuth();
  const [activeTab, setActiveTab] = useState<AccountTab>('username');
  const [username, setUsername] = useState(user?.username || '');
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingUsername, setSavingUsername] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mfaStatus, setMfaStatus] = useState<MfaStatus | null>(null);
  const [mfaLoading, setMfaLoading] = useState(false);
  const [setupPassword, setSetupPassword] = useState('');
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [setupCode, setSetupCode] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [showRebind, setShowRebind] = useState(false);
  const [disableDialogOpen, setDisableDialogOpen] = useState(false);
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(false);
  const [passkeyName, setPasskeyName] = useState('');
  const [passkeyDevicePreference, setPasskeyDevicePreference] = useState<PasskeyDevicePreference>('auto');
  const [addingPasskey, setAddingPasskey] = useState(false);
  const [editingPasskeyId, setEditingPasskeyId] = useState<string | null>(null);
  const [editingPasskeyName, setEditingPasskeyName] = useState('');
  const [renamingPasskey, setRenamingPasskey] = useState(false);
  const [pendingPasskeyDelete, setPendingPasskeyDelete] = useState<PasskeySummary | null>(null);

  useEffect(() => {
    setUsername(user?.username || '');
  }, [user?.username]);

  const loadMfaStatus = useCallback(async () => {
    try {
      setMfaStatus(await apiFetch('/admin/account/mfa'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法读取双重身份验证状态');
    }
  }, [apiFetch]);

  const loadPasskeys = useCallback(async () => {
    try {
      const data = await apiFetch('/admin/account/passkeys');
      setPasskeys(Array.isArray(data.passkeys) ? data.passkeys : []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法读取通行密钥');
    }
  }, [apiFetch]);

  useEffect(() => {
    if (activeTab === 'security' && !mfaStatus) void loadMfaStatus();
  }, [activeTab, loadMfaStatus, mfaStatus]);

  useEffect(() => {
    if (activeTab === 'security') void loadPasskeys();
  }, [activeTab, loadPasskeys]);

  useEffect(() => {
    let cancelled = false;
    if (!setup?.uri) {
      setQrDataUrl('');
      return () => { cancelled = true; };
    }
    QRCode.toDataURL(setup.uri, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#111827', light: '#ffffff' },
    }).then((url) => {
      if (!cancelled) setQrDataUrl(url);
    }).catch(() => {
      if (!cancelled) toast.error('二维码生成失败，请手动输入密钥');
    });
    return () => { cancelled = true; };
  }, [setup?.uri]);

  const handleChangeUsername = async () => {
    const nextUsername = username.trim();
    if (!nextUsername) { toast.error('用户名不能为空'); return; }
    if (nextUsername === user?.username) { toast.info('用户名没有变化'); return; }

    setSavingUsername(true);
    try {
      const result = await apiFetch('/admin/account/username', {
        method: 'POST',
        body: JSON.stringify({ username: nextUsername }),
      });
      const nextUser = result.user || { username: nextUsername };
      updateUser(nextUser);
      setUsername(nextUser.username || nextUsername);
      toast.success('用户名修改成功');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '修改失败');
    } finally {
      setSavingUsername(false);
    }
  };

  const handleChangePassword = async () => {
    if (!oldPassword || !newPassword || !confirmPassword) { toast.error('请填写所有字段'); return; }
    if (newPassword !== confirmPassword) { toast.error('两次输入的新密码不一致'); return; }
    if (newPassword.length < 6) { toast.error('密码长度至少 6 位'); return; }

    setSaving(true);
    try {
      await apiFetch('/admin/account/chpasswd', {
        method: 'POST',
        body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
      });
      toast.success('密码修改成功');
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '修改失败');
    } finally {
      setSaving(false);
    }
  };

  const startMfaSetup = async () => {
    if (!setupPassword) { toast.error('请输入当前密码'); return; }
    setMfaLoading(true);
    try {
      const result = await apiFetch('/admin/account/mfa/setup', {
        method: 'POST',
        body: JSON.stringify({ password: setupPassword }),
      });
      setSetup(result as MfaSetup);
      setSetupCode('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法开始绑定');
    } finally {
      setMfaLoading(false);
    }
  };

  const enableMfa = async () => {
    if (!setup) return;
    const code = normalizeMfaCode(setupCode, 'totp');
    if (!code) { toast.error('请输入 6 位动态验证码'); return; }

    setMfaLoading(true);
    try {
      const result = await apiFetch('/admin/account/mfa/enable', {
        method: 'POST',
        body: JSON.stringify({ setup_token: setup.setup_token, code }),
      });
      setRecoveryCodes(Array.isArray(result.recovery_codes) ? result.recovery_codes : []);
      setSetup(null);
      setSetupPassword('');
      setSetupCode('');
      await loadMfaStatus();
      toast.success('双重身份验证已启用');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '启用失败');
    } finally {
      setMfaLoading(false);
    }
  };

  const regenerateRecoveryCodes = async () => {
    setMfaLoading(true);
    try {
      const result = await apiFetch('/admin/account/mfa/recovery-codes', { method: 'POST' });
      setRecoveryCodes(Array.isArray(result.recovery_codes) ? result.recovery_codes : []);
      await loadMfaStatus();
      toast.success('恢复码已重新生成，旧恢复码已失效');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重新生成失败');
    } finally {
      setMfaLoading(false);
    }
  };

  const disableMfa = async () => {
    setDisableDialogOpen(false);
    if (!await requestMfaStepUp()) return;
    setMfaLoading(true);
    try {
      await apiFetch('/admin/account/mfa/disable', { method: 'POST' });
      setSetup(null);
      setSetupPassword('');
      await loadMfaStatus();
      toast.success('双重身份验证已关闭');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '关闭失败');
    } finally {
      setMfaLoading(false);
    }
  };

  const copyRecoveryCodes = async () => {
    await navigator.clipboard.writeText(formatRecoveryCodesText(recoveryCodes, user?.username || 'admin'));
    toast.success('恢复码已复制');
  };

  const addPasskey = async () => {
    if (!passkeySupported()) {
      toast.error('当前浏览器不支持通行密钥');
      return;
    }
    setAddingPasskey(true);
    try {
      const optionsResult = await apiFetch('/admin/account/passkeys/options', {
        method: 'POST',
        body: JSON.stringify({
          preferred_authenticator_type: passkeyDevicePreference,
        }),
      });
      let credential;
      try {
        credential = await startRegistration({ optionsJSON: optionsResult.options });
      } catch (error) {
        toast.error(passkeyErrorMessage(error));
        return;
      }
      const result = await apiFetch('/admin/account/passkeys', {
        method: 'POST',
        body: JSON.stringify({
          response: credential,
          name: passkeyName.trim() || '通行密钥',
        }),
      });
      setPasskeys(Array.isArray(result.passkeys) ? result.passkeys : []);
      setPasskeyName('');
      toast.success('通行密钥已添加');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '添加通行密钥失败');
    } finally {
      setAddingPasskey(false);
    }
  };

  const startRenamePasskey = (passkey: PasskeySummary) => {
    setEditingPasskeyId(passkey.id);
    setEditingPasskeyName(passkey.name);
  };

  const cancelRenamePasskey = () => {
    setEditingPasskeyId(null);
    setEditingPasskeyName('');
  };

  const savePasskeyRename = async () => {
    if (!editingPasskeyId) return;
    const nextName = editingPasskeyName.trim();
    if (!nextName) {
      toast.error('通行密钥名称不能为空');
      return;
    }
    if (nextName.length > 64) {
      toast.error('通行密钥名称不能超过 64 个字符');
      return;
    }
    setRenamingPasskey(true);
    try {
      const result = await apiFetch('/admin/account/passkeys/rename', {
        method: 'POST',
        body: JSON.stringify({ id: editingPasskeyId, name: nextName }),
      });
      setPasskeys(Array.isArray(result.passkeys) ? result.passkeys : []);
      cancelRenamePasskey();
      toast.success('通行密钥名称已更新');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重命名通行密钥失败');
    } finally {
      setRenamingPasskey(false);
    }
  };

  const deletePasskey = async () => {
    const target = pendingPasskeyDelete;
    if (!target) return;
    setPendingPasskeyDelete(null);
    setPasskeysLoading(true);
    try {
      const result = await apiFetch('/admin/account/passkeys/delete', {
        method: 'POST',
        body: JSON.stringify({ id: target.id }),
      });
      setPasskeys(Array.isArray(result.passkeys) ? result.passkeys : []);
      if (editingPasskeyId === target.id) {
        cancelRenamePasskey();
      }
      toast.success('通行密钥已删除');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除通行密钥失败');
    } finally {
      setPasskeysLoading(false);
    }
  };

  return (
    <div className="admin-account-page">
      <Flex className="admin-parent-title-row" justify="between" align="center" mb="3">
        <Flex align="center" gap="2"><User size={20} /><Heading size="5">账户设置</Heading></Flex>
      </Flex>

      <Flex className="admin-subnav-action-row" justify="between" align="center" wrap="wrap" gap="3" mb="3">
        <Tabs.Root value={activeTab} onValueChange={(value) => {
          cancelRenamePasskey();
          setActiveTab(value as AccountTab);
        }}>
          <Tabs.List className="admin-subnav-row">
            <Tabs.Trigger value="username">更改用户名</Tabs.Trigger>
            <Tabs.Trigger value="password">更改密码</Tabs.Trigger>
            <Tabs.Trigger value="security">身份验证</Tabs.Trigger>
          </Tabs.List>
        </Tabs.Root>
      </Flex>

      {activeTab === 'username' && (
        <Card className="admin-account-card">
          <Heading size="3" mb="3">更改用户名</Heading>
          <Flex direction="column" gap="3">
            <label>
              <Text size="2" weight="bold">用户名</Text>
              <TextField.Root className="admin-account-input" value={username} autoComplete="username" spellCheck={false} onChange={e => setUsername(e.target.value)} />
            </label>
            <Button variant="soft" onClick={handleChangeUsername} disabled={savingUsername || username.trim() === (user?.username || '')}>
              <Save size={16} />{savingUsername ? '保存中...' : '修改用户名'}
            </Button>
          </Flex>
        </Card>
      )}

      {activeTab === 'password' && (
        <Card className="admin-account-card">
          <Heading size="3" mb="3">更改密码</Heading>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleChangePassword();
            }}
            onInput={(e) => {
              const target = e.target as HTMLInputElement;
              if (target.name === 'current-password') setOldPassword(target.value);
              if (target.name === 'new-password') setNewPassword(target.value);
              if (target.name === 'confirm-password') setConfirmPassword(target.value);
            }}
          >
            {/* 隐藏的 username 字段，供 Chrome/Edge 密码管理器关联账户 */}
            <input
              type="text"
              name="username"
              autoComplete="username"
              value={user?.username || ''}
              readOnly
              style={{ position: 'absolute', width: 0, height: 0, opacity: 0, pointerEvents: 'none', border: 'none' }}
              tabIndex={-1}
              aria-hidden="true"
            />
            <Flex direction="column" gap="3">
              <label>
                <Text size="2" weight="bold">旧密码</Text>
                <TextField.Root
                  className="admin-account-input"
                  name="current-password"
                  type="password"
                  value={oldPassword}
                  autoComplete="current-password"
                  onChange={e => setOldPassword(e.target.value)}
                  onInput={e => setOldPassword((e.target as HTMLInputElement).value)}
                />
              </label>
              <label>
                <Text size="2" weight="bold">新密码</Text>
                <TextField.Root
                  className="admin-account-input"
                  name="new-password"
                  type="password"
                  value={newPassword}
                  autoComplete="new-password"
                  onChange={e => setNewPassword(e.target.value)}
                  onInput={e => setNewPassword((e.target as HTMLInputElement).value)}
                />
              </label>
              <label>
                <Text size="2" weight="bold">确认新密码</Text>
                <TextField.Root
                  className="admin-account-input"
                  name="confirm-password"
                  type="password"
                  value={confirmPassword}
                  autoComplete="new-password"
                  onChange={e => setConfirmPassword(e.target.value)}
                  onInput={e => setConfirmPassword((e.target as HTMLInputElement).value)}
                />
              </label>
              <Button type="submit" disabled={saving}>
                <Save size={16} />{saving ? '保存中...' : '修改密码'}
              </Button>
            </Flex>
          </form>
        </Card>
      )}

      {activeTab === 'security' && (
        <Card className="admin-account-card admin-account-security-card">
          <Flex justify="between" align="center" gap="3" mb="4" wrap="wrap">
            <Box>
              <Heading size="3">TOTP 双重身份验证</Heading>
              <Text size="2" color="gray">兼容 Google Authenticator、Microsoft Authenticator、1Password 等验证器。</Text>
            </Box>
            <Badge color={mfaStatus?.enabled ? 'green' : 'gray'} size="2">
              {mfaStatus?.enabled ? '已启用' : '未启用'}
            </Badge>
          </Flex>

          {!mfaStatus ? (
            <Text color="gray">正在读取状态...</Text>
          ) : mfaStatus.enabled && !setup ? (
            <Flex direction="column" gap="4">
              <Callout.Root color="green"><Callout.Icon><ShieldCheck size={18} /></Callout.Icon><Callout.Text>账户已受双重身份验证保护，敏感操作确认在通过后 30 分钟内有效。</Callout.Text></Callout.Root>
              <Box className="mfa-status-grid">
                <Text size="2" color="gray">启用时间</Text><Text size="2">{mfaStatus.enabled_at ? new Date(mfaStatus.enabled_at).toLocaleString() : '-'}</Text>
                <Text size="2" color="gray">剩余恢复码</Text><Text size="2">{mfaStatus.recovery_codes_remaining} 个</Text>
              </Box>
              <Flex gap="2" wrap="wrap">
                <Button variant="soft" onClick={() => setShowRebind((value) => !value)} disabled={mfaLoading}><QrCode size={16} />重新绑定验证器</Button>
                <Button variant="soft" onClick={() => void regenerateRecoveryCodes()} disabled={mfaLoading}><RefreshCw size={16} />重新生成恢复码</Button>
                <Button color="red" variant="soft" onClick={() => setDisableDialogOpen(true)} disabled={mfaLoading}><ShieldOff size={16} />关闭双重验证</Button>
              </Flex>
              {showRebind && (
                <Box className="mfa-rebind-panel">
                  <Text size="2" weight="bold">重新绑定验证器</Text>
                  <Text size="2" color="gray">输入当前密码后生成新密钥；完成绑定前，现有验证器继续有效。</Text>
                  <Flex gap="2" mt="2" wrap="wrap">
                    <TextField.Root className="mfa-password-input" type="password" value={setupPassword} autoComplete="current-password" placeholder="当前密码" onChange={e => setSetupPassword(e.target.value)} />
                    <Button onClick={() => void startMfaSetup()} disabled={mfaLoading || !setupPassword}><KeyRound size={16} />开始重新绑定</Button>
                  </Flex>
                </Box>
              )}
            </Flex>
          ) : setup ? (
            <Flex direction="column" gap="4">
              <Callout.Root color="amber"><Callout.Icon><QrCode size={18} /></Callout.Icon><Callout.Text>扫描二维码后输入当前动态验证码。验证成功前不会替换现有配置。</Callout.Text></Callout.Root>
              <Flex className="mfa-setup-layout" gap="4" align="start">
                <Box className="mfa-qr-box">{qrDataUrl ? <img src={qrDataUrl} alt="TOTP 二维码" /> : <Text color="gray">正在生成二维码...</Text>}</Box>
                <Flex direction="column" gap="3" className="mfa-setup-fields">
                  <Box><Text size="2" weight="bold">无法扫码时手动输入</Text><code className="mfa-secret-code">{setup.secret}</code></Box>
                  <label><Text size="2" weight="bold">6 位动态验证码</Text><TextField.Root className="admin-account-input" value={setupCode} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" onChange={e => setSetupCode(e.target.value)} /></label>
                  <Flex gap="2" wrap="wrap">
                    <Button onClick={() => void enableMfa()} disabled={mfaLoading}><ShieldCheck size={16} />{mfaLoading ? '验证中...' : '确认启用'}</Button>
                    <Button variant="soft" color="gray" onClick={() => { setSetup(null); setSetupCode(''); }} disabled={mfaLoading}>取消</Button>
                  </Flex>
                </Flex>
              </Flex>
            </Flex>
          ) : (
            <Flex direction="column" gap="4">
              <Callout.Root><Callout.Icon><ShieldCheck size={18} /></Callout.Icon><Callout.Text>启用后，登录后台及执行敏感操作时需要动态验证码或恢复码。</Callout.Text></Callout.Root>
              <label><Text size="2" weight="bold">当前密码</Text><TextField.Root className="admin-account-input" type="password" value={setupPassword} autoComplete="current-password" placeholder="验证当前密码后开始绑定" onChange={e => setSetupPassword(e.target.value)} /></label>
              <Button onClick={() => void startMfaSetup()} disabled={mfaLoading || !setupPassword}><QrCode size={16} />{mfaLoading ? '处理中...' : '开始设置'}</Button>
            </Flex>
          )}
        </Card>
      )}

      {activeTab === 'security' && (
        <Card className="admin-account-card" style={{ marginTop: 16 }}>
          <Flex justify="between" align="center" gap="3" mb="4" wrap="wrap">
            <Box>
              <Heading size="3">通行密钥（Passkey）</Heading>
              <Text size="2" color="gray">使用 Windows Hello、Touch ID 或 1Password 直接登录；通行密钥登录会跳过 TOTP。</Text>
            </Box>
            <Badge color={passkeys.length > 0 ? 'green' : 'gray'} size="2">{passkeys.length} 个</Badge>
          </Flex>

          {!passkeySupported() ? (
            <Callout.Root color="amber">
              <Callout.Icon><Fingerprint size={18} /></Callout.Icon>
              <Callout.Text>当前浏览器不支持通行密钥。请使用 Chrome、Edge、Safari 或 Firefox 的最新版本。</Callout.Text>
            </Callout.Root>
          ) : (
            <Flex direction="column" gap="4">
              {passkeys.length === 0 ? (
                <Text size="2" color="gray">尚未绑定通行密钥。绑定后可以不用密码直接登录。</Text>
              ) : (
                <Flex direction="column" gap="2">
                  {passkeys.map((passkey) => {
                    const isEditing = editingPasskeyId === passkey.id;
                    return (
                      <Flex key={passkey.id} justify="between" align="center" gap="3" wrap="wrap" style={{ padding: '8px 0', borderBottom: '1px solid var(--gray-a4)' }}>
                        <Box style={{ flex: '1 1 220px' }}>
                          {isEditing ? (
                            <Flex gap="2" align="center" wrap="wrap">
                              <TextField.Root
                                size="1"
                                value={editingPasskeyName}
                                maxLength={64}
                                autoFocus
                                disabled={renamingPasskey}
                                onChange={(event) => setEditingPasskeyName(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') {
                                    event.preventDefault();
                                    void savePasskeyRename();
                                  } else if (event.key === 'Escape') {
                                    event.preventDefault();
                                    cancelRenamePasskey();
                                  }
                                }}
                                style={{ flex: '1 1 180px' }}
                              />
                              <Button size="1" onClick={() => void savePasskeyRename()} disabled={renamingPasskey}>
                                <Check size={14} />保存
                              </Button>
                              <Button size="1" variant="soft" color="gray" onClick={cancelRenamePasskey} disabled={renamingPasskey}>
                                <X size={14} />取消
                              </Button>
                            </Flex>
                          ) : (
                            <Text size="2" weight="bold">{passkey.name}</Text>
                          )}
                          <Text size="1" color="gray" style={{ display: 'block' }}>
                            创建：{new Date(passkey.created_at).toLocaleString()}
                            {passkey.last_used_at ? ` · 最近使用：${new Date(passkey.last_used_at).toLocaleString()}` : ''}
                          </Text>
                        </Box>
                        {!isEditing && (
                          <Flex gap="2">
                            <Button variant="soft" size="1" onClick={() => startRenamePasskey(passkey)} disabled={passkeysLoading || renamingPasskey}>
                              <Pencil size={14} />重命名
                            </Button>
                            <Button color="red" variant="soft" size="1" onClick={() => setPendingPasskeyDelete(passkey)} disabled={passkeysLoading || renamingPasskey}>
                              <Trash2 size={14} />删除
                            </Button>
                          </Flex>
                        )}
                      </Flex>
                    );
                  })}
                </Flex>
              )}

              <Flex direction="column" gap="2">
                <Text size="2" weight="bold">绑定设备偏好</Text>
                <SegmentedControl.Root
                  value={passkeyDevicePreference}
                  onValueChange={(value) => setPasskeyDevicePreference(value as PasskeyDevicePreference)}
                >
                  <SegmentedControl.Item value="auto">自动</SegmentedControl.Item>
                  <SegmentedControl.Item value="localDevice">本机设备</SegmentedControl.Item>
                  <SegmentedControl.Item value="remoteDevice">手机扫码</SegmentedControl.Item>
                  <SegmentedControl.Item value="securityKey">安全密钥</SegmentedControl.Item>
                </SegmentedControl.Root>
              </Flex>

              <Flex gap="2" wrap="wrap" align="end">
                <label style={{ flex: '1 1 240px' }}>
                  <Text size="2" weight="bold" style={{ display: 'block', marginBottom: 6 }}>通行密钥名称</Text>
                  <TextField.Root
                    className="admin-account-input"
                    value={passkeyName}
                    maxLength={64}
                    placeholder="例如：Windows Hello / MacBook Touch ID"
                    onChange={(event) => setPasskeyName(event.target.value)}
                  />
                </label>
                <Button onClick={() => void addPasskey()} disabled={addingPasskey}>
                  <Fingerprint size={16} />{addingPasskey ? '添加中...' : '添加通行密钥'}
                </Button>
              </Flex>

              <Text size="1" color="gray">
                添加时需要通过一次 TOTP 确认（如果已启用）。通行密钥只保存在你的设备或密码管理器中，服务器只保存公钥。若 Chrome 提示无法连接 Google 密码管理工具，可先选择「本机设备」或在弹窗中点击「换个通行密钥」。
              </Text>
            </Flex>
          )}
        </Card>
      )}

      <Dialog.Root open={Boolean(pendingPasskeyDelete)} onOpenChange={(open) => { if (!open && !passkeysLoading) setPendingPasskeyDelete(null); }}>
        <Dialog.Content style={{ maxWidth: 440 }}>
          <Dialog.Title>
            <Flex align="center" gap="2"><Trash2 size={20} />确认删除通行密钥</Flex>
          </Dialog.Title>
          <Dialog.Description size="2" color="gray">
            删除后这个通行密钥将无法再用于登录。如果已启用 TOTP，仍可使用密码 + 动态验证码登录。
          </Dialog.Description>
          <Flex justify="end" gap="2" mt="4">
            <Button variant="soft" color="gray" disabled={passkeysLoading} onClick={() => setPendingPasskeyDelete(null)}>取消</Button>
            <Button color="red" disabled={passkeysLoading} onClick={() => void deletePasskey()}>
              <Trash2 size={16} />{passkeysLoading ? '删除中...' : '确认删除'}
            </Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>

      <Dialog.Root open={disableDialogOpen} onOpenChange={(open) => { if (!mfaLoading) setDisableDialogOpen(open); }}>
        <Dialog.Content style={{ maxWidth: 440 }}>
          <Dialog.Title>
            <Flex align="center" gap="2"><ShieldOff size={20} />确认关闭双重身份验证</Flex>
          </Dialog.Title>
          <Dialog.Description size="2" color="gray">
            关闭后，登录和敏感操作将不再需要动态验证码，现有恢复码也会立即失效。
          </Dialog.Description>
          <Flex justify="end" gap="2" mt="4">
            <Button variant="soft" color="gray" disabled={mfaLoading} onClick={() => setDisableDialogOpen(false)}>取消</Button>
            <Button color="red" disabled={mfaLoading} onClick={() => void disableMfa()}>
              <ShieldOff size={16} />{mfaLoading ? '关闭中...' : '确认关闭'}
            </Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>

      <Dialog.Root open={recoveryCodes.length > 0} onOpenChange={(open) => { if (!open) setRecoveryCodes([]); }}>
        <Dialog.Content className="mfa-recovery-dialog" style={{ maxWidth: 520 }}>
          <Dialog.Title>保存恢复码</Dialog.Title>
          <Dialog.Description color="red" mb="3">恢复码只显示这一次。每个恢复码只能使用一次，请离线安全保存。</Dialog.Description>
          <div className="mfa-recovery-code-grid">
            {recoveryCodes.map((code) => <code key={code}>{code}</code>)}
          </div>
          <Flex justify="end" gap="2" mt="4" wrap="wrap">
            <Button variant="soft" onClick={() => void copyRecoveryCodes()}><Copy size={16} />复制</Button>
            <Button variant="soft" onClick={() => downloadRecoveryCodes(recoveryCodes, user?.username || 'admin')}><Download size={16} />下载文本</Button>
            <Button onClick={() => setRecoveryCodes([])}>我已保存</Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>
    </div>
  );
}