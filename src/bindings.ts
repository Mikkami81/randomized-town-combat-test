export const defaultBindings = {
  forward: 'KeyW', left: 'KeyA', back: 'KeyS', right: 'KeyD',
  sprint: 'Shift', kneel: 'Control', prone: 'KeyZ', cover: 'Space',
  reload: 'KeyR', view: 'MouseMiddle', stats: 'F3', fireMode: 'KeyX', mark: 'KeyT',
  nightVision: 'KeyN',
  upperAccessory: 'KeyK',
  loadout: 'KeyB',
} as const;

export type Action = keyof typeof defaultBindings;
export type Bindings = Record<Action, string>;

export const actionLabels: Record<Action, string> = {
  forward: '前进', left: '左移', back: '后退', right: '右移', sprint: '冲刺',
  kneel: '跪姿 / 滑铲', prone: '卧姿 / 飞扑', cover: '贴靠 / 翻越',
  reload: '轻按换弹 / 长按检查弹匣', view: '切换视角', stats: '性能统计', fireMode: '切换射击模式',
  mark: '标记敌人',
  nightVision: '全彩夜视仪',
  upperAccessory: '开关手电筒所在的上导轨配件',
  loadout: '重生点附近 / 旁观时换装',
};

export function inputCode(code: string) {
  return code === 'ShiftLeft' || code === 'ShiftRight' ? 'Shift'
    : code === 'ControlLeft' || code === 'ControlRight' ? 'Control' : code;
}

export function bindableKey(code: string) {
  return /^(Key[A-Z]|Digit[0-9]|Arrow(Up|Down|Left|Right)|Space|Shift|Control|F[2-9]|F10)$/.test(code)
    && !['KeyH', 'KeyM', 'KeyF', 'F2', 'F8', 'F9', 'F10', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].includes(code);
}

export function bindingLabel(code: string) {
  return ({ MouseMiddle: '鼠标中键', Control: 'Ctrl', Space: '空格',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' } as Record<string, string>)[code]
    ?? code.replace(/^(Key|Digit)/, '');
}

export function restoreBindings(saved: unknown): Bindings {
  const result: Bindings = { ...defaultBindings };
  if (!saved || typeof saved !== 'object') return result;
  const input = saved as Partial<Bindings>;
  if (!input.fireMode && Object.values(input).includes(defaultBindings.fireMode)) {
    result.fireMode = ['KeyX', 'KeyB', 'KeyN', 'KeyJ', 'KeyK', 'KeyL', 'Digit5', 'Digit6', 'Digit7']
      .find(code => !Object.values(input).includes(code)) ?? 'KeyX';
  }
  for (const action of Object.keys(defaultBindings) as Action[]) {
    const value = input[action];
    if (typeof value === 'string' && (bindableKey(value) || (action === 'view' && value === 'MouseMiddle'))) {
      result[action] = value;
    }
  }
  if (!input.mark && Object.keys(result).some(key => key !== 'mark' && result[key as Action] === result.mark)) {
    result.mark = ['KeyT', 'KeyB', 'KeyN', 'KeyJ', 'KeyK', 'KeyL', 'F4']
      .find(code => !Object.values(result).includes(code)) ?? result.mark;
  }
  if (!input.nightVision && Object.keys(result).some(key => key !== 'nightVision' && result[key as Action] === result.nightVision)) {
    result.nightVision = ['KeyN', 'KeyJ', 'KeyK', 'KeyL', 'F4'].find(code => !Object.values(result).includes(code)) ?? 'KeyN';
  }
  if (!input.upperAccessory && Object.keys(result).some(key => key !== 'upperAccessory' && result[key as Action] === result.upperAccessory)) {
    result.upperAccessory = ['KeyK', 'KeyL', 'KeyJ', 'F4'].find(code => !Object.values(result).includes(code)) ?? 'KeyK';
  }
  if (!input.loadout && Object.keys(result).some(key => key !== 'loadout' && result[key as Action] === result.loadout)) {
    result.loadout = ['KeyB', 'KeyJ', 'KeyL', 'Digit6', 'F4'].find(code => !Object.values(result).includes(code)) ?? 'KeyB';
  }
  return new Set(Object.values(result)).size === Object.keys(result).length ? result : { ...defaultBindings };
}
