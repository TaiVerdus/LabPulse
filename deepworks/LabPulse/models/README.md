# models/

ErrP 分析默认只找 `personal_errp_lda.pkl`；没有就冷启动（按反馈事件截窗、不评分）。

## 个人模型

- 只用于本人数据；换设备、换电极接线（`setup_id`）后需要重新训练。
- 样本来自网页核验：`reviews/<id>/_verifications.json`（`error→1`、`clear→0`、`insufficient` 跳过）。
- 训练两步：

  ```powershell
  python analysis/errp_dataset.py --out models/errp_dataset.npz
  python analysis/train_personal_model.py --dataset models/errp_dataset.npz
  ```

- 样本门槛：≥16 条且每类 ≥6；否则拒绝训练（退出码 3），继续核验后再试。
- pickle 至少包含：`detector`（`SlidingErrPDetector`）、`channels`、`sfreq_model`、
  `tmin`、`tmax`、`feature_mode`、`model_scope: "personal"`、`setup_id`、`metrics`。
- 分析脚本会核对通道顺序与采样率；不匹配直接拒绝，不按位置硬套。

## 演示模型

- 重新生成：`python analysis/train_demo_model.py`（合成数据，seed 固定）。
- 演示会话：`python analysis/make_demo_session.py` → `reviews/2026-11-23_errp-demo/`。
- 演示模型不会被自动选中；分析时要显式 `--model models/demo_errp_lda.pkl`，
  合并时加 `--allow-demo`，结果不能当作个人结论。
