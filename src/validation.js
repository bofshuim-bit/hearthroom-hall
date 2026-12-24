export function stripControls(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
}

export function cleanDisplayName(value) {
  const text = stripControls(value).replace(/\s+/g, ' ').trim()
  if (text.length < 2 || text.length > 16) {
    return { error: '昵称需要 2～16 个字符' }
  }
  return { value: text }
}

export function cleanPassword(value) {
  const password = String(value ?? '')
  if (password.length < 4 || password.length > 64) {
    return { error: '密码需要 4～64 位' }
  }
  return { value: password }
}

export function cleanChatText(value, maxLength, label = '消息') {
  const text = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
  if (!text) return { error: `${label}不能为空` }
  if (text.length > maxLength) return { error: `${label}不能超过 ${maxLength} 个字符` }
  return { value: text }
}

export function cleanLabel(value, maxLength, label = '名称') {
  const text = stripControls(value).replace(/\s+/g, ' ').trim()
  if (!text) return { error: `${label}不能为空` }
  if (text.length > maxLength) return { error: `${label}不能超过 ${maxLength} 个字符` }
  return { value: text }
}

export function cleanTag(value) {
  const text = stripControls(value).replace(/\s+/g, ' ').trim()
  if (text.length > 40) return { error: '个性签名不能超过 40 个字符' }
  return { value: text }
}

export function cleanColor(value) {
  const color = String(value ?? '')
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return { error: '颜色格式不正确' }
  return { value: color.toLowerCase() }
}
