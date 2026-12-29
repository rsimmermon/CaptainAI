import { ipcRenderer } from 'electron';
import type { ProcessNode } from './process-tree';

const collapsed = new Set<number>();
ipcRenderer.on('processes:snapshot', (_event, root: ProcessNode, complete: boolean) => {
  let count = 0;
  const active = new Set<number>();
  function render(node: ProcessNode): HTMLElement {
    count++;
    active.add(node.pid);
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = node.owner ? node.owner + ' · ' + node.name : node.name;
    const pid = document.createElement('small');
    pid.textContent = 'PID ' + node.pid;
    if (node.children.length) {
      const branch = document.createElement('details');
      branch.open = !collapsed.has(node.pid);
      const summary = document.createElement('summary');
      summary.append(label, pid);
      branch.append(summary);
      const list = document.createElement('ul');
      list.append(...node.children.map(render));
      branch.append(list);
      branch.ontoggle = () => {
        if (!branch.isConnected) return;
        if (branch.open) collapsed.delete(node.pid);
        else collapsed.add(node.pid);
      };
      item.append(branch);
    } else item.append(label, pid);
    return item;
  }
  const focused = document.activeElement?.closest('li')?.querySelector('small')?.textContent;
  const list = document.getElementById('tree')!;
  list.replaceChildren(render(root));
  if (focused) Array.from(list.querySelectorAll('summary')).find(el => el.querySelector('small')?.textContent === focused)?.focus({preventScroll:true});
  for (const pid of collapsed) if (!active.has(pid)) collapsed.delete(pid);
  document.getElementById('status')!.textContent = count + (count === 1 ? ' process' : ' processes') +
    ' · ' + new Date().toLocaleTimeString() + (complete ? '' : ' · System scan unavailable. Showing known processes.');
});
