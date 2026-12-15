export const MAX_VIDEO_ATTEMPTS = 5;
// Match the provider's terminal face-screening verdict, including its translated Mivo receipt.
export function faceReviewRejected(reason) {
  const message=String(reason || '');
  if (/余额不足|额度不足|insufficient.?quota|unauthorized|forbidden|认证失败|任务取消|cancelled/i.test(message)) return false;
  return /PrivacyInformation|may contain (?:a )?real person/i.test(message)
    || /(?:人脸|真人)[^。；\n]{0,48}(?:拒绝|未通过|没有通过|不通过|驳回|不允许)|(?:拒绝|未通过|不通过)[^。；\n]{0,25}(?:人脸|真人)/.test(message);
}

export function retryableVideoFailure(reason) {
  const message = String(reason || '');
  if (faceReviewRejected(message)) return true;
  if (/PrivacyInformation|real person|人脸|余额|额度|配额|付款|quota|balance|payment|密钥|权限|账号|认证|unauthorized|forbidden|api.?key|authenticat|内容|审核|违规|敏感|版权|content|policy|safety|moderation|参数|不支持|invalid|unsupported|cancel|取消/i.test(message)) return false;
  return /限流|服务繁忙|暂时不可用|服务内部错误|超时|timeout|timed out|temporar|overload|rate.?limit|internal.?server.?error|service.?unavailable/i.test(message);
}

// 没下单就停住的那一类：宿主把参考文件交给出片工具时，文件授权被拒绝、取消或等超时了。
export function handoffBlocked(reason) {
  return /ATTACHMENT_INVALID|文件授权|授权确认|参考图交接|交接.*(超时|取消|拒绝)/.test(String(reason || ''));
}
