export const ENGINEERING_SKILL_NAME = 'engineering-review'
export const ENGINEERING_SKILL_DESCRIPTION =
  'PCB / 电子设计审阅：KiCad PCB、BOM 位号/封装交叉核对、Gerber 阻焊/焊盘检查、KiCad 版本差异、kicad-cli 制造级 DRC、层叠预览与交接预检；不画板、不做 ERC/信号完整性。'
export const ENGINEERING_SKILL_WHEN_TO_USE =
  '当任务涉及 PCB 评审、KiCad .kicad_pcb、BOM 核对、Gerber/Drill 制造文件交接、板框/层/线宽/过孔风险时使用；机械 CAD/BIM 或纯前端 UI 不适用。'
export const ENGINEERING_SKILL_CONTENT = `# Engineering Review · PCB

把 PCB 从“文件都在”推进到“板框、层、BOM、走线、过孔、Gerber、DRC 可交接”。它不是画板工具。

## 流程

1. \`engineering_inspect({ action: 'inspect', path })\` 读取目录或单个文件。
2. 检查返回的 board / bom / gerbers：
   - 板框、层数、器件、焊盘
   - 走线数、过孔数、网络数
   - 最小线宽、最小过孔孔径
   - BOM 位号与数量
   - Gerber/Drill 层是否齐全
3. \`engineering_inspect({ action: 'preflight', path })\` 做交接预检。
4. \`engineering_inspect({ action: 'preview', path })\` 生成 Gerber 层叠 SVG 预览。
5. \`engineering_inspect({ action: 'diff', path: 'old.kicad_pcb', comparePath: 'new.kicad_pcb' })\` 对比两版位号/封装/焊盘/网络/走线/过孔/层/尺寸。
6. error 修复；warning 逐项确认；manual 由人确认板厂工艺与版本。
7. 需要留档时传 \`register: true\`，通过 designHub 把 JSON 报告登记为 Artifact。

## 规则

- 无 Edge.Cuts → error
- 无 footprint / 走线 / 网络 → warning
- 最小线宽 < 0.1mm → warning
- 最小过孔钻孔 < 0.2mm → warning
- BOM 重复位号 → error
- BOM 缺位号/数量 → warning
- BOM 与 PCB 位号不一致 → warning
- BOM 封装与 PCB footprint 不一致 → warning
- Gerber 缺 F.Cu/B.Cu/Mask/Silk/Edge/Drill → warning
- Gerber Edge.Cuts 外包尺寸与 PCB 板框差 >1mm → warning
- Gerber 解析失败 → warning
- 有阻焊 Gerber 但焊盘附近无开窗 → warning
- 全部焊盘都匹配不到开窗 → origin 偏移嫌疑 warning

## 边界

- 不解析 Gerber 光圈/铜皮，不替代 ERC、阻抗、SI/PI、安规。
- DRC 调用本机 kicad-cli pcb drc；未安装 KiCad 时明确报引擎不可用，不伪造制造级结果。
- 阻焊开窗检查是坐标近似匹配，不是 KiCad DRC；Gerber 原点不同会触发 origin 嫌疑。
- 版本差异只比较已解析的统计/坐标/网络名，不做铜皮形状或完整连通性 diff。
- 不画板、不改封装、不生成制造文件。
- BOM 不校验电气参数、替代料与供应链。
- 板厂工艺以实际板厂能力为准。`

export function registerEngineeringSkill(ctx, warn) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : undefined
  if (skills === null || skills === undefined || typeof skills.register !== 'function') return false
  try {
    ctx.effect(() => skills.register({
      name: ENGINEERING_SKILL_NAME,
      description: ENGINEERING_SKILL_DESCRIPTION,
      whenToUse: ENGINEERING_SKILL_WHEN_TO_USE,
      content: ENGINEERING_SKILL_CONTENT,
      source: 'runtime',
    }), 'engineering-hub: engineering-review skill')
    return true
  } catch (error) {
    if (typeof warn === 'function') warn('engineering-review skill registration failed', error)
    return false
  }
}
