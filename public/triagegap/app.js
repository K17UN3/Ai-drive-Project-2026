(() => {
  'use strict';

  const aiEnabled = document.body.dataset.aiEnabled === 'true';

  // アプリケーション状態
  const state = {
    mode: 'register', // 'register' | 'search'
    maxMinutes: 30,
    maxFocusLevel: 'low',
    isBusy: false,
    tasks: [],
    recentlyCompleted: [],
    chatHistory: [],
    highlightedTaskIds: new Set(),
  };

  // DOM参照
  const el = {
    toast: document.getElementById('tg-toast'),
    modeRegisterBtn: document.getElementById('mode-register-btn'),
    modeSearchBtn: document.getElementById('mode-search-btn'),
    quickSearchPanel: document.getElementById('quick-search-panel'),
    filterMinutesGroup: document.getElementById('filter-minutes-group'),
    filterFocusGroup: document.getElementById('filter-focus-group'),
    quickSearchSubmitBtn: document.getElementById('quick-search-submit-btn'),
    interactForm: document.getElementById('interact-form'),
    interactLabel: document.getElementById('interact-label'),
    interactTextarea: document.getElementById('interact-textarea'),
    charCounter: document.getElementById('char-counter'),
    interactSubmitBtn: document.getElementById('interact-submit-btn'),
    aiResponseArea: document.getElementById('ai-response-area'),
    chatHistoryCount: document.getElementById('chat-history-count'),
    chatHistoryList: document.getElementById('chat-history-list'),
    activeTaskCount: document.getElementById('active-task-count'),
    refreshBoardBtn: document.getElementById('refresh-board-btn'),
    activeTaskList: document.getElementById('active-task-list'),
    completedTaskCount: document.getElementById('completed-task-count'),
    completedTaskList: document.getElementById('completed-task-list'),
  };

  /**
   * 通知トーストを表示する
   */
  function showToast(message, type = 'info') {
    el.toast.textContent = message;
    el.toast.className = `tg-toast ${type}`;
  }

  function hideToast() {
    el.toast.textContent = '';
    el.toast.className = 'tg-toast hidden';
  }

  /**
   * 二重送信防止のため通信中の操作ロックを切り替える
   */
  function setBusy(busy, loadingLabel = '') {
    state.isBusy = busy;
    el.quickSearchSubmitBtn.disabled = busy;
    el.refreshBoardBtn.disabled = busy;

    if (!aiEnabled) {
      el.interactSubmitBtn.disabled = true;
    } else {
      el.interactSubmitBtn.disabled = busy;
      if (busy && loadingLabel) {
        el.interactSubmitBtn.textContent = loadingLabel;
      } else {
        updateModeUi();
      }
    }
  }

  /**
   * 現在のモード（register / search）に応じて左ペインUIを切り替える
   */
  function updateModeUi() {
    const isRegister = state.mode === 'register';

    el.modeRegisterBtn.classList.toggle('active', isRegister);
    el.modeRegisterBtn.setAttribute('aria-selected', String(isRegister));

    el.modeSearchBtn.classList.toggle('active', !isRegister);
    el.modeSearchBtn.setAttribute('aria-selected', String(!isRegister));

    el.quickSearchPanel.classList.toggle('hidden', isRegister);

    if (isRegister) {
      el.interactLabel.textContent =
        '課題の要項・やることメモを入力（AIが小タスクへ自動分解します）';
      el.interactTextarea.placeholder =
        '例：明日17時までにWeb開発の設計書を提出する。まず要件確認15分とER図作成30分をやる。';
      el.interactSubmitBtn.textContent = 'AIで課題を分解・登録する';
    } else {
      el.interactLabel.textContent =
        'または自然言語でスキマ時間・体調を相談（AIが条件を抽出して検索します）';
      el.interactTextarea.placeholder =
        '例：あと25分くらい空き時間があるけど、少し眠いので軽めの作業を探したい';
      el.interactSubmitBtn.textContent = 'AIにスキマ時間タスクを相談する';
    }
  }

  /**
   * 締切日時（ISO文字列）を日本時間表示にフォーマットする
   */
  function formatDeadlineJst(deadlineIso) {
    if (!deadlineIso) {
      return { text: '締切: 設定なし', isOverdue: false };
    }
    const date = new Date(deadlineIso);
    if (Number.isNaN(date.getTime())) {
      return { text: '締切: 設定なし', isOverdue: false };
    }

    const isOverdue = date.getTime() <= Date.now();
    const formatted = new Intl.DateTimeFormat('ja-JP', {
      timeZone: 'Asia/Tokyo',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);

    return {
      text: isOverdue ? `締切超過: ${formatted}` : `締切: ${formatted}`,
      isOverdue,
    };
  }

  /**
   * 集中度ラベルとCSSクラスを返す
   */
  function getFocusInfo(focusLevel) {
    switch (focusLevel) {
      case 'low':
        return { label: '集中度: 低', className: 'tg-focus-low' };
      case 'high':
        return { label: '集中度: 高', className: 'tg-focus-high' };
      case 'medium':
      default:
        return { label: '集中度: 中', className: 'tg-focus-medium' };
    }
  }

  /**
   * 優先度スコアに応じたCSSクラスを返す
   */
  function getScoreClass(score) {
    if (score >= 75) return 'tg-score-high';
    if (score >= 45) return 'tg-score-mid';
    return 'tg-score-low';
  }

  /**
   * 右ペインの未完了タスク一覧をXSS安全（textContentのみ使用）に再描画する
   */
  function renderActiveTasks() {
    el.activeTaskCount.textContent = `${state.tasks.length} 件`;
    el.activeTaskList.replaceChildren();

    if (state.tasks.length === 0) {
      const emptyBox = document.createElement('div');
      emptyBox.className = 'tg-empty-box';
      emptyBox.textContent =
        '未完了のタスクはありません。左側の「課題登録」から課題文を入力して分解してみましょう。';
      el.activeTaskList.appendChild(emptyBox);
      return;
    }

    for (const task of state.tasks) {
      const card = document.createElement('article');
      card.className = 'tg-task-card';
      if (state.highlightedTaskIds.has(task.id)) {
        card.classList.add('highlighted');
      }

      const mainDiv = document.createElement('div');
      mainDiv.className = 'tg-task-main';

      const topRow = document.createElement('div');
      topRow.className = 'tg-task-top';

      const scoreBadge = document.createElement('span');
      scoreBadge.className = `tg-score-badge ${getScoreClass(task.priorityScore)}`;
      scoreBadge.textContent = `優先度 ${task.priorityScore}pt`;

      const timeBadge = document.createElement('span');
      timeBadge.className = 'tg-meta-badge';
      timeBadge.textContent = `約 ${task.estimatedMinutes} 分`;

      const focusInfo = getFocusInfo(task.focusLevel);
      const focusBadge = document.createElement('span');
      focusBadge.className = `tg-meta-badge ${focusInfo.className}`;
      focusBadge.textContent = focusInfo.label;

      topRow.append(scoreBadge, timeBadge, focusBadge);

      const titleEl = document.createElement('h3');
      titleEl.className = 'tg-task-title';
      titleEl.textContent = task.title;

      const deadlineInfo = formatDeadlineJst(task.deadline);
      const deadlineEl = document.createElement('p');
      deadlineEl.className = 'tg-task-deadline';
      if (deadlineInfo.isOverdue) {
        deadlineEl.classList.add('overdue');
      }
      deadlineEl.textContent = deadlineInfo.text;

      mainDiv.append(topRow, titleEl, deadlineEl);

      // アクションボタン群
      const btnGroup = document.createElement('div');
      btnGroup.className = 'tg-task-buttons';

      const completeBtn = document.createElement('button');
      completeBtn.type = 'button';
      completeBtn.className = 'tg-btn tg-btn-complete';
      completeBtn.textContent = '完了';
      completeBtn.addEventListener('click', () => handleToggleStatus(task.id, true));

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'tg-btn tg-btn-delete';
      deleteBtn.textContent = '削除';
      deleteBtn.addEventListener('click', () => handleDeleteTask(task.id));

      btnGroup.append(completeBtn, deleteBtn);
      card.append(mainDiv, btnGroup);
      el.activeTaskList.appendChild(card);
    }
  }

  /**
   * 右ペインの「最近完了したタスク（24時間以内復元枠）」を描画する
   */
  function renderCompletedTasks() {
    el.completedTaskCount.textContent = `${state.recentlyCompleted.length} 件`;
    el.completedTaskList.replaceChildren();

    if (state.recentlyCompleted.length === 0) {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'tg-completed-meta';
      emptyNote.textContent = '過去24時間以内に完了したタスクはありません。';
      el.completedTaskList.appendChild(emptyNote);
      return;
    }

    for (const task of state.recentlyCompleted) {
      const item = document.createElement('div');
      item.className = 'tg-completed-item';

      const info = document.createElement('div');
      const titleSpan = document.createElement('div');
      titleSpan.className = 'tg-completed-title';
      titleSpan.textContent = task.title;

      const metaDiv = document.createElement('div');
      metaDiv.className = 'tg-completed-meta';
      metaDiv.textContent = `所要 ${task.estimatedMinutes} 分`;

      info.append(titleSpan, metaDiv);

      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'tg-btn tg-btn-ghost';
      undoBtn.textContent = '元に戻す';
      undoBtn.addEventListener('click', () => handleToggleStatus(task.id, false));

      item.append(info, undoBtn);
      el.completedTaskList.appendChild(item);
    }
  }

  /**
   * 左ペインの「直近の課題・相談履歴（タスク連動型）」を描画する
   */
  function renderChatHistory() {
    if (!el.chatHistoryCount || !el.chatHistoryList) return;

    el.chatHistoryCount.textContent = `${state.chatHistory.length} 件`;
    el.chatHistoryList.replaceChildren();

    if (state.chatHistory.length === 0) {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'tg-completed-meta';
      emptyNote.textContent = '現在保持されている課題・相談履歴はありません。';
      el.chatHistoryList.appendChild(emptyNote);
      return;
    }

    for (const chat of state.chatHistory) {
      const item = document.createElement('div');
      item.className = 'tg-history-item';

      const header = document.createElement('div');
      header.className = 'tg-history-header';

      const tag = document.createElement('span');
      tag.className =
        chat.mode === 'search' ? 'tg-history-tag search' : 'tg-history-tag';
      tag.textContent = chat.mode === 'search' ? 'スキマ検索' : '課題登録';

      const countSpan = document.createElement('span');
      countSpan.className = 'tg-completed-meta';
      countSpan.textContent = `連動タスク ${chat.linkedTaskCount} 件`;

      header.append(tag, countSpan);

      const userDiv = document.createElement('div');
      userDiv.className = 'tg-history-user';
      userDiv.textContent = `Q: ${chat.userMessage}`;

      const aiDiv = document.createElement('div');
      aiDiv.className = 'tg-history-ai';
      aiDiv.textContent = `A: ${chat.aiResponse}`;

      item.append(header, userDiv, aiDiv);
      el.chatHistoryList.appendChild(item);
    }
  }

  /**
   * APIレスポンスの JSON を安全にパースして返す共通 fetch ラッパー
   */
  async function requestJson(url, options = {}) {
    const response = await fetch(url, {
      headers: {
        'Content-Type': 'application/json',
      },
      ...options,
    });

    if (response.status === 204) {
      return null;
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {
      throw new Error('サーバーからの応答解析に失敗しました。');
    }

    if (!response.ok || !payload || payload.status === 'error') {
      const msg =
        payload && typeof payload.message === 'string'
          ? payload.message
          : `エラーが発生しました (HTTP ${response.status})`;
      throw new Error(msg);
    }

    return payload.data;
  }

  /**
   * タスク一覧（未完了・24h以内完了）をサーバーから取得しボードを更新する
   */
  async function loadTasks(showFeedback = false) {
    try {
      const data = await requestJson('/api/triagegap/tasks', { method: 'GET' });
      state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
      state.recentlyCompleted = Array.isArray(data.recentlyCompleted)
        ? data.recentlyCompleted
        : [];
      state.chatHistory = Array.isArray(data.chatHistory)
        ? data.chatHistory
        : [];
      renderActiveTasks();
      renderCompletedTasks();
      renderChatHistory();
      if (showFeedback) {
        showToast('最新の日時基準で優先度スコアを再計算しました。', 'info');
      }
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  /**
   * 左ペインのAI応答カードを描画する
   */
  function renderAiResponseCard(data) {
    el.aiResponseArea.replaceChildren();

    const card = document.createElement('div');
    card.className = 'tg-response-card';

    if (data.resultType === 'mode_mismatch') {
      card.classList.add('mismatch');

      const title = document.createElement('h3');
      title.className = 'tg-response-title';
      title.textContent = '入力内容とモードスイッチが異なっています';

      const body = document.createElement('p');
      body.className = 'tg-response-body';
      body.textContent = data.message;

      const actions = document.createElement('div');
      actions.className = 'tg-mismatch-actions';

      const execRegisterBtn = document.createElement('button');
      execRegisterBtn.type = 'button';
      execRegisterBtn.className = 'tg-btn tg-btn-primary';
      execRegisterBtn.textContent = '「課題登録」として実行する';
      execRegisterBtn.addEventListener('click', () => {
        state.mode = 'register';
        updateModeUi();
        submitAiText(data.originalText, true);
      });

      const execSearchBtn = document.createElement('button');
      execSearchBtn.type = 'button';
      execSearchBtn.className = 'tg-btn tg-btn-secondary';
      execSearchBtn.textContent = '「スキマ時間検索」として実行する';
      execSearchBtn.addEventListener('click', () => {
        state.mode = 'search';
        updateModeUi();
        submitAiText(data.originalText, true);
      });

      actions.append(execRegisterBtn, execSearchBtn);
      card.append(title, body, actions);
      el.aiResponseArea.appendChild(card);
      return;
    }

    if (data.resultType === 'registered') {
      const title = document.createElement('h3');
      title.className = 'tg-response-title';
      title.textContent = '課題の分解・登録が完了しました';

      const body = document.createElement('p');
      body.className = 'tg-response-body';
      body.textContent = data.message;

      card.append(title, body);

      if (Array.isArray(data.createdTasks) && data.createdTasks.length > 0) {
        const list = document.createElement('ul');
        list.className = 'tg-mini-list';
        for (const t of data.createdTasks) {
          const li = document.createElement('li');
          li.textContent = `${t.title}（約${t.estimatedMinutes}分 / 優先度 ${t.priorityScore}pt）`;
          list.appendChild(li);
        }
        card.appendChild(list);
      }

      el.aiResponseArea.appendChild(card);
      return;
    }

    if (data.resultType === 'search_result') {
      card.classList.add('search');

      const title = document.createElement('h3');
      title.className = 'tg-response-title';
      title.textContent = 'スキマ時間タスクの抽出結果';

      const body = document.createElement('p');
      body.className = 'tg-response-body';
      body.textContent = data.message;

      card.append(title, body);

      if (Array.isArray(data.matchedTasks) && data.matchedTasks.length > 0) {
        const list = document.createElement('ul');
        list.className = 'tg-mini-list';
        for (const t of data.matchedTasks) {
          const li = document.createElement('li');
          li.textContent = `★ ${t.title}（約${t.estimatedMinutes}分 / 優先度 ${t.priorityScore}pt）`;
          list.appendChild(li);
        }
        card.appendChild(list);
      }

      el.aiResponseArea.appendChild(card);
    }
  }

  /**
   * テキスト入力を POST /api/triagegap/interact へ送信する
   */
  async function submitAiText(text, confirmedMode = false) {
    if (state.isBusy) return;

    const trimmed = text.trim();
    if (!trimmed) {
      showToast('課題文または相談内容を入力してください。', 'error');
      return;
    }
    if (trimmed.length > 2000) {
      showToast('入力テキストは 2,000 文字以内で入力してください。', 'error');
      return;
    }
    if (/<\/?[a-z][\s\S]*?>/i.test(trimmed)) {
      showToast(
        '無効な文字（HTMLタグやスクリプトなど）が含まれています。通常のテキストで入力してください。',
        'error'
      );
      return;
    }

    hideToast();
    setBusy(true, 'AIが解析中...');

    try {
      const data = await requestJson('/api/triagegap/interact', {
        method: 'POST',
        body: JSON.stringify({
          mode: state.mode,
          actionType: 'ai_text',
          text: trimmed,
          confirmedMode,
        }),
      });

      renderAiResponseCard(data);

      if (data.resultType === 'registered') {
        el.interactTextarea.value = '';
        el.charCounter.textContent = '0 / 2000 文字';
        state.highlightedTaskIds = new Set(
          (data.createdTasks || []).map((t) => t.id)
        );
        state.tasks = Array.isArray(data.tasks) ? data.tasks : state.tasks;
        if (Array.isArray(data.chatHistory)) {
          state.chatHistory = data.chatHistory;
          renderChatHistory();
        }
        renderActiveTasks();
        showToast(data.message, 'success');
      } else if (data.resultType === 'search_result') {
        state.highlightedTaskIds = new Set(
          (data.matchedTasks || []).map((t) => t.id)
        );
        state.tasks = Array.isArray(data.tasks) ? data.tasks : state.tasks;
        if (Array.isArray(data.chatHistory)) {
          state.chatHistory = data.chatHistory;
          renderChatHistory();
        }
        renderActiveTasks();
      }
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  /**
   * クイック検索条件を POST /api/triagegap/interact へ送信する
   */
  async function submitQuickFilter() {
    if (state.isBusy) return;

    hideToast();
    setBusy(true);

    try {
      const data = await requestJson('/api/triagegap/interact', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'search',
          actionType: 'quick_filter',
          quickFilter: {
            maxMinutes: state.maxMinutes,
            maxFocusLevel: state.maxFocusLevel,
          },
        }),
      });

      renderAiResponseCard(data);
      state.highlightedTaskIds = new Set(
        (data.matchedTasks || []).map((t) => t.id)
      );
      state.tasks = Array.isArray(data.tasks) ? data.tasks : state.tasks;
      renderActiveTasks();
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  /**
   * タスクの完了（true）または24時間以内Undo復元（false）を実行する
   */
  async function handleToggleStatus(taskId, isCompleted) {
    if (state.isBusy) return;
    setBusy(true);

    try {
      await requestJson(`/api/triagegap/tasks/${taskId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isCompleted }),
      });

      state.highlightedTaskIds.delete(taskId);
      await loadTasks(false);
      showToast(
        isCompleted
          ? 'タスクを完了にしました（24時間以内は下の欄から元に戻せます）。'
          : 'タスクを未完了ボードへ復元しました。',
        'success'
      );
    } catch (error) {
      showToast(error.message, 'error');
      await loadTasks(false);
    } finally {
      setBusy(false);
    }
  }

  /**
   * タスクを物理削除する
   */
  async function handleDeleteTask(taskId) {
    if (state.isBusy) return;
    setBusy(true);

    try {
      await requestJson(`/api/triagegap/tasks/${taskId}`, {
        method: 'DELETE',
      });

      state.highlightedTaskIds.delete(taskId);
      await loadTasks(false);
      showToast('タスクを削除しました。', 'info');
    } catch (error) {
      showToast(error.message, 'error');
      await loadTasks(false);
    } finally {
      setBusy(false);
    }
  }

  // ==================== イベントリスナー登録 ====================
  el.modeRegisterBtn.addEventListener('click', () => {
    state.mode = 'register';
    updateModeUi();
  });

  el.modeSearchBtn.addEventListener('click', () => {
    state.mode = 'search';
    updateModeUi();
  });

  el.filterMinutesGroup.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-minutes]');
    if (!btn) return;
    state.maxMinutes = Number(btn.dataset.minutes);
    for (const chip of el.filterMinutesGroup.querySelectorAll('.tg-chip')) {
      chip.classList.toggle('active', chip === btn);
    }
  });

  el.filterFocusGroup.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-focus]');
    if (!btn) return;
    state.maxFocusLevel = btn.dataset.focus;
    for (const chip of el.filterFocusGroup.querySelectorAll('.tg-chip')) {
      chip.classList.toggle('active', chip === btn);
    }
  });

  el.quickSearchSubmitBtn.addEventListener('click', submitQuickFilter);

  el.interactTextarea.addEventListener('input', () => {
    const len = el.interactTextarea.value.length;
    el.charCounter.textContent = `${len} / 2000 文字`;
  });

  el.interactForm.addEventListener('submit', (event) => {
    event.preventDefault();
    submitAiText(el.interactTextarea.value, false);
  });

  el.refreshBoardBtn.addEventListener('click', () => {
    state.highlightedTaskIds.clear();
    loadTasks(true);
  });

  // 初期化実行
  updateModeUi();
  loadTasks(false);
})();