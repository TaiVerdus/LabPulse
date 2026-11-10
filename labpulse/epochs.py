"""事件切窗与基线校正。"""
import numpy as np


def make_epochs(raw, events, tmin, tmax, picks=None, baseline=(None, 0)):
    """mne 切窗薄封装，返回 epochs 数组 (n_epochs, n_ch, n_times) µV。"""
    import mne
    ep = mne.Epochs(
        raw, events, tmin=tmin, tmax=tmax, picks=picks,
        baseline=baseline, preload=True, verbose=False,
    )
    return ep.get_data(copy=False) * 1e6  # V -> µV


def pairwise_trial_check(events, id_a, id_b, max_lag_s, sfreq):
    """校验每个 id_a 事件后 max_lag_s 内有且仅有一个 id_b 事件（trial 配对完整性）。

    ErrP-HRI：S7（反馈出现）为对齐锚点，S4/5/6 为标签事件，二者应成对出现。
    """
    a = events[events[:, 2] == id_a][:, 0]
    b = events[events[:, 2] == id_b][:, 0]
    lag = int(max_lag_s * sfreq)
    ok, missing, extra = 0, 0, 0
    used = set()
    for t in a:
        cand = [i for i, tb in enumerate(b) if i not in used and 0 <= tb - t <= lag]
        if cand:
            ok += 1
            used.add(cand[0])
        else:
            missing += 1
    extra = len(b) - len(used)
    return {"paired": ok, "missing_label": missing, "unpaired_label_events": extra}
