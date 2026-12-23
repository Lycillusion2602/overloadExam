// Accessible, in-app confirmation for actions that need a decision.
export function confirmAction({ title, message, confirmText = '确认', cancelText = '取消', signal }) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const previous = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'action-dialog';
    const heading = document.createElement('h2');
    heading.id = 'action-dialog-title';
    heading.textContent = title;
    const description = document.createElement('p');
    description.id = 'action-dialog-description';
    description.textContent = message;
    dialog.setAttribute('aria-labelledby', heading.id);
    dialog.setAttribute('aria-describedby', description.id);
    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn--secondary';
    cancel.textContent = cancelText;
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'btn btn--primary';
    confirm.textContent = confirmText;
    let settled = false;
    function finish(value) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      dialog.close();
      dialog.remove();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
      resolve(value);
    }
    function onAbort() { finish(false); }
    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(false); });
    signal?.addEventListener('abort', onAbort, { once: true });
    actions.append(cancel, confirm);
    dialog.append(heading, description, actions);
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}
