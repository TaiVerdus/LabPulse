"""LabPulse — ErrP 实时识别（滴普杯竞赛轨主线）。

子模块：
- io:      OpenBCI RAW txt / EEGLAB .set 读取
- epochs:  事件切窗与基线
- classify: 特征提取 + LDA + 交叉验证
"""

__version__ = "0.1.0"
