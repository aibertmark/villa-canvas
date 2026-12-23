# Blender 5.2+ 建模与大模型 MCP 软装闭环指南

本仓库将 **确定性硬装建模** 与 **大模型驱动的软装/灯光微调** 分层解耦：

1. **硬装确定性生成**（[blender/build_scene.py](../blender/build_scene.py)）：按 `private/project.json`（Schema v2）精准生成地面、楼板、吊顶、带门窗挖洞的墙体、踢脚线、玻璃/窗框、PBR 材质槽、预设相机、太阳光与吸顶面光，并自动配置 macOS Apple Silicon Metal GPU（Cycles + OpenImageDenoise）。
2. **大模型 + Blender MCP 语义软装与视觉自检**：打开 `private/scene.blend` 后，由 Antigravity / Codex / Claude 通过 Blender MCP 调用 BlenderKit、Poly Haven CC0 资产库及 [blender/assets_helper.py](../blender/assets_helper.py) 进行资产标准化、布光和视口截图自检。
3. **GLB 同步回显**：将确认摆放的家具模型导出为轻量化 `.glb` 放进 `private/assets/`，并在 `private/project.json` 的 `items[]` 中绑定，即可在 Villa Canvas 网页 Three.js 中实时交互查看。

要做照片级漫游或效果图，先读[照片级做法](../skills/photoreal/SKILL.md)，或通过 Villa Canvas MCP 调用 `rc_blender_and_render` 的 `photo_guide`。

---

## 坐标系与集合约定

- **坐标转换（无镜像右手系）**：
  - Villa Canvas：`(X 向右, Y 向上, Z 向下)`
  - Blender：`(X = X_rc, Y = -Z_rc, Z = Y_rc)`
  - 导出 glTF/GLB 时开启 `export_yup=True`，即可无损还原回 Villa Canvas 坐标系。
- **标准集合结构**：
  - `RC_Architecture`：地面、楼板、吊顶、墙体、踢脚线
  - `RC_Openings`：窗框、门套、玻璃
  - `RC_Furniture`：家具模型及 `RC_Slot_<id>` 占位盒
  - `RC_Lights`：主太阳光与房间顶灯
  - `RC_Cameras`：预设渲染机位

---

## 大模型操作 Blender MCP 标准流程

当用户在 Blender 5.2+ 中打开 `private/scene.blend` 并连接 Blender MCP 后，AI 助手应按以下闭环执行：

### 1. 检查场景与插件状态
通过 `get_objects_summary` 浏览对象清单，并通过 `execute_blender_code` 加载助手模块：

```python
import os, sys, bpy
repo_dir = os.path.dirname(os.path.dirname(bpy.data.filepath))
sys.path.insert(0, os.path.join(repo_dir, "blender"))
import assets_helper as ah

print(ah.check_blenderkit())
```

### 2. 拉取 Poly Haven CC0 环境光与 PBR 材质（免费、零授权障碍）
```python
cache = os.path.join(os.path.dirname(bpy.data.filepath), "assets", "polyhaven")
# 搜索并应用 HDRI 自然光
print(ah.search_polyhaven("interior studio", asset_type="hdris", limit=5))
ah.apply_polyhaven_hdri("studio_small_09", cache_dir=cache, resolution="2k", strength=0.8)

# 搜索并替换地板/墙面 PBR 材质
print(ah.search_polyhaven("oak floor", asset_type="textures", limit=5))
ah.apply_polyhaven_material("laminate_floor_02", "RC_Mat_teak", cache_dir=cache, resolution="1k")
```

### 3. 结合 BlenderKit 放置软装并标准化尺寸
在 Blender 中通过 BlenderKit 搜索并拖入/下载家具后，务必使用 `replace_slot_with_object` 或 `normalize_object` 统一底面归零（`Z=0`）和真实米制尺寸，防止模型浮空、穿地或 10 倍缩放错误：

```python
# 用 BlenderKit 导入的对象直接替换占位盒 RC_Slot_sofa-slot
print(ah.replace_slot_with_object("RC_Slot_sofa-slot", "NordicSofa", fit_width=True))

# 或手动标准化任意已导入对象到指定坐标
print(ah.normalize_object("CoffeeTable", target_width=1.2, place_at=(2.4, -2.1, 0.0)))
```

### 4. 视口自检闭环（防穿模 / 防朝向错误）
- 调用 MCP 工具 `render_viewport_to_path` 截取主相机视角与俯视视角图片；
- AI 读取截图检查：家具是否穿墙、是否悬空、沙发/床朝向是否正确、灯光是否过曝或死黑；
- 如有偏差，调整 `location` / `rotation_euler.z` 或灯光能量并再次截图确认。

### 5. 打包保存与导出 GLB 回显网页
```python
# 打包外部贴图（便于后续 Modal / RunPod / Colab 云端无依赖渲染）
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile()

# 导出单件家具 GLB 供 private/project.json 的 items[].asset 引用
assets_dir = os.path.join(os.path.dirname(bpy.data.filepath), "assets")
ah.export_object_glb("NordicSofa", os.path.join(assets_dir, "nordic_sofa.glb"))
```
