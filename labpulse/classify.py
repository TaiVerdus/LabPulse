"""特征提取与单试次分类（ErrP 离线基线）。

基线方法（论文级起点，后续再升级）：
- 特征：选定通道 ERP 波形直接降采样成特征向量（经典 ErrP-LDA 做法）
- 分类：LDA（类不平衡下以 balanced accuracy / AUC 评估）
"""
import numpy as np
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.metrics import balanced_accuracy_score, roc_auc_score
from sklearn.model_selection import StratifiedKFold


def erp_features(epochs, decimate=4):
    """(n_epochs, n_ch, n_times) -> (n_epochs, n_ch * n_times_down)。"""
    return epochs[:, :, ::decimate].reshape(len(epochs), -1)


def lda_cv(X, y, n_splits=5, seed=42):
    """分层 K 折交叉验证 LDA，返回 dict（含逐折指标与均值）。"""
    skf = StratifiedKFold(n_splits=n_splits, shuffle=True, random_state=seed)
    bac, auc = [], []
    for tr, te in skf.split(X, y):
        clf = LinearDiscriminantAnalysis(solver="lsqr", shrinkage="auto")
        clf.fit(X[tr], y[tr])
        pred = clf.predict(X[te])
        bac.append(balanced_accuracy_score(y[te], pred))
        if hasattr(clf, "predict_proba"):
            auc.append(roc_auc_score(y[te], clf.predict_proba(X[te])[:, 1]))
    return {
        "balanced_acc": float(np.mean(bac)),
        "balanced_acc_folds": [round(float(b), 3) for b in bac],
        "auc": float(np.mean(auc)) if auc else None,
        "n_epochs": int(len(y)),
        "n_positive": int(np.sum(y == 1)),
    }
