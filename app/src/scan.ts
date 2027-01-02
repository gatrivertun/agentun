import { t } from './i18n';

/** 打开摄像头扫码。accept 返回 true 表示认得这个码；取消时返回 null。 */
export function scanCode(root: HTMLElement, accept: (text: string) => boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const el = document.createElement('section');
    el.className = 'scan';
    el.setAttribute('aria-label', t('扫码连接', 'Scan to connect'));
    el.innerHTML = `<video playsinline muted></video><div class="scan-frame"></div>
      <p role="status">${t('对准电脑上的二维码', 'Point at the QR code on your computer')}</p>
      <small>${t('电脑上双击“手机配对.bat”就会显示二维码', 'Run 手机配对.bat on your computer to show the code')}</small>
      <button>${t('取消', 'Cancel')}</button>`;
    root.appendChild(el);
    const video = el.querySelector('video')!;
    const say = (text: string) => (el.querySelector('p')!.textContent = text);
    let stream: MediaStream | null = null;
    let open = true;

    const finish = (code: string | null) => {
      if (!open) return;
      open = false;
      stream?.getTracks().forEach((track) => track.stop());
      document.removeEventListener('agentun-back', onBack);
      document.removeEventListener('visibilitychange', onHide);
      el.remove();
      resolve(code);
    };
    const onBack = (e: Event) => {
      e.preventDefault();
      finish(null);
    };
    const onHide = () => document.hidden && stream && finish(null); // 切走就关掉摄像头
    document.addEventListener('agentun-back', onBack);
    document.addEventListener('visibilitychange', onHide);
    el.querySelector('button')!.addEventListener('click', () => finish(null));

    void (async () => {
      const [{ default: jsQR }, media] = await Promise.all([
        import('jsqr'),
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }),
      ]);
      stream = media;
      if (!open) return media.getTracks().forEach((track) => track.stop());
      video.srcObject = media;
      await video.play();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const tick = () => {
        if (!open) return;
        if (video.videoWidth) {
          const k = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight));
          canvas.width = Math.round(video.videoWidth * k);
          canvas.height = Math.round(video.videoHeight * k);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const hit = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
          if (hit?.data && accept(hit.data)) return finish(hit.data);
          if (hit?.data) say(t('这不是 Agentun 的配对码', 'This is not an Agentun code'));
        }
        window.setTimeout(tick, 120);
      };
      tick();
    })().catch((err: unknown) => {
      if (!open) return;
      const denied = err instanceof DOMException && err.name === 'NotAllowedError';
      say(
        denied
          ? t('没有相机权限。到手机设置里允许 Agentun 使用相机，或改用粘贴配对码。', 'Camera access is off. Allow it in your phone settings, or paste the code instead.')
          : t('相机打不开，改用粘贴配对码吧。', 'The camera did not open. Paste the code instead.')
      );
      el.classList.add('failed');
    });
  });
}
