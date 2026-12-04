"""Evaluate both classifiers on already segmented EEG trials."""
import json
import sys

import numpy as np
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
from sklearn.metrics import balanced_accuracy_score, confusion_matrix


def dataset(part):
    trials = np.asarray(part["trials"], dtype=float)
    labels = np.asarray(part["labels"])
    if trials.ndim != 3 or not (2 <= trials.shape[1] <= 64 and 8 <= trials.shape[2] <= 4096):
        raise ValueError("试次需要采用 [试次][通道][采样点] 的结构，且每个试次大小一致。")
    if labels.shape != (len(trials),) or not np.all(np.isin(labels, [0, 1])):
        raise ValueError("每个试次需对应一个 0 或 1 的标签。")
    if not np.isfinite(trials).all():
        raise ValueError("脑电片段含缺失值或无穷值。")
    return trials, labels.astype(int)


def demo():
    rng = np.random.default_rng(42)
    labels = np.repeat([0, 1], 24)
    waveform = np.sin(np.linspace(0, 2 * np.pi, 80))

    def session():
        noise = rng.normal(0, 0.6, (len(labels), 4, 80))
        noise[:, 0, :] += (labels[:, None] * 2 - 1) * waveform
        return {"trials": noise, "labels": labels}

    return {"train": session(), "test": session()}


def features(trials):
    return np.stack([part.mean(axis=-1) for part in np.array_split(trials, 8, axis=-1)], axis=-1).reshape(len(trials), -1)


def evaluate(payload):
    synthetic = payload.get("demo") is True
    data = demo() if synthetic else payload
    train, train_y = dataset(data["train"])
    test, test_y = dataset(data["test"])
    if train.shape[1:] != test.shape[1:]:
        raise ValueError("训练和测试的通道数和采样点数必须一致。")
    if np.bincount(train_y, minlength=2).min() < 3 or np.bincount(test_y, minlength=2).min() < 1:
        raise ValueError("训练集每类至少 3 个试次，测试集必须包含两类。")
    if not synthetic:
        train_epochs = {epoch.tobytes() for epoch in train}
        if any(epoch.tobytes() in train_epochs for epoch in test):
            raise ValueError("训练与测试存在完全相同的试次，请使用独立录制。")

    def report(predicted):
        return {"balanced_accuracy": balanced_accuracy_score(test_y, predicted),
                "confusion": confusion_matrix(test_y, predicted, labels=[0, 1]).tolist()}

    lda = LinearDiscriminantAnalysis(solver="lsqr", shrinkage="auto")
    results = {"LDA": report(lda.fit(features(train), train_y).predict(features(test)))}
    try:
        from metabci.brainda.algorithms.decomposition.dsp import DCPM
        model = DCPM(n_components=min(3, train.shape[1]))
        results["DCPM"] = report(model.fit(train, train_y).predict(test))
    except ImportError as error:
        results["DCPM"] = {"error": f"当前 Python 缺少 MetaBCI 或其依赖：{error.name}"}
    except (ValueError, np.linalg.LinAlgError) as error:
        results["DCPM"] = {"error": f"官方 DCPM 无法拟合这些片段：{error}"}
    return {"demo": synthetic, "train_count": len(train), "test_count": len(test), "results": results}


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        print(json.dumps(evaluate(json.load(sys.stdin)), ensure_ascii=False, allow_nan=False))
    except (KeyError, ValueError, TypeError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
