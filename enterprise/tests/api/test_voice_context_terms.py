from casepilot_api.codex_context_build import _term_hints


def test_recognizes_speaker_segments_from_user_text_only():
    hints = _term_hints("Android 端测试sdz功能", [])
    assert set(hints) == {"SDZ"}
    for field in ("speakerId", "开始时间", "结束时间"):
        assert field in hints["SDZ"]
    assert _term_hints("ASDZ 或 SDZ2", [{"question": "SDZ", "answer": "不确定"}]) == {}
    assert _term_hints("双人录音", [{"answer": "是 SDZ"}]) == hints


def test_product_names_do_not_select_a_voice_task():
    assert _term_hints("LifeLogger 登录", []) == {}
