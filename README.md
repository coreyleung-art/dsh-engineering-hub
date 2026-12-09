# Engineering Hub · PCB 审阅

> Design Hub 的独立工程垂直包 P0。不做画板，不做 DRC/ERC。

## 能力

- 读取 KiCad `.kicad_pcb`：板框、层、footprint、焊盘、走线、过孔、网络、板厚、最小线宽/过孔
- 读取 BOM CSV：位号、数量、重复位号、空位号、封装
- BOM ↔ PCB 交叉核对：位号覆盖、封装名归一化匹配（`Package_SO:SOIC-8` ↔ `SOIC-8`）
- 扫描 Gerber/Drill：按文件名识别 F.Cu/B.Cu/Mask/Silk/Edge/Drill，检查缺层
- 解析 Gerber RS-274X 子集：D01/D02/D03、线/闪光/区域、圆弧、单位/格式、aperture
- 阻焊开窗与焊盘交叉检查：F.Mask/B.Mask flash/region 与 PCB 焊盘坐标近似匹配
- KiCad 版本差异：两版位号/封装/焊盘/网络/走线/过孔/层/板框尺寸 diff
- 生成 Gerber 层叠 SVG 预览（板框/铜层/阻焊/丝印）
- 确定性预检：板框、器件、走线、网络、线宽、过孔、BOM 位号/封装一致性、Gerber 完整性/板框尺寸、阻焊开窗匹配
- 通过 `designHub` service 登记 JSON 报告、Run 与 Artifact

## 工具

```js
engineering_inspect({ action: 'formats' })
engineering_inspect({ action: 'inspect', path: 'hardware/' })
engineering_inspect({ action: 'preflight', path: 'hardware/', register: true })
engineering_inspect({ action: 'preview', path: 'hardware/' })
engineering_inspect({ action: 'diff', path: 'old.kicad_pcb', comparePath: 'new.kicad_pcb' })
```

也可直接传单个 `.kicad_pcb` 或 BOM `.csv`。预览写到 `.engineering-hub/previews/*.svg`。

## 目录约定

```text
hardware/
  board.kicad_pcb
  bom.csv
  gerber/
    board-F_Cu.gtl
    board-B_Cu.gbl
    board-F_Mask.gts
    board-B_Mask.gbs
    board-F_SilkS.gto
    board-Edge_Cuts.gko
    board.drl
```

Gerber 层识别支持扩展名与常见文件名片段；未识别文件会进入 `unknown`。

## 边界

- 不画板、不改封装、不生成制造文件
- 不解析 Gerber 光圈宏/step-repeat，不做 DRC/ERC、阻抗、SI/PI、安规
- Gerber 预览是层叠线框/区域预览，不是制造级渲染
- 版本差异只比较统计/坐标/网络名，不做铜皮形状或完整连通性 diff
- BOM 不校验电气参数、替代料、供应链
- 板厂工艺以实际板厂能力为准

## 测试

```bash
node tests/engineering.test.mjs
```

覆盖：S-expression、板框/层/器件/走线/过孔、BOM、BOM 封装交叉核对、Gerber 清单、Gerber 几何/边界/SVG、阻焊开窗/焊盘匹配、KiCad 版本 diff、缺板框预检、渲染。
