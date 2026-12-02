document.addEventListener('DOMContentLoaded', () => {
  const errorBox = document.getElementById('global-error');
  const infoBox = document.getElementById('global-info');
  const roomCountLabel = document.getElementById('room-count-label');
  const roomListEl = document.getElementById('room-list');
  const emptyRoomsMsg = document.getElementById('empty-rooms-msg');
  const refreshBtn = document.getElementById('refresh-rooms-btn');
  const createForm = document.getElementById('create-room-form');
  const createBtn = document.getElementById('create-room-btn');
  const roomNameInput = document.getElementById('new-room-name');
  const roomPasswordInput = document.getElementById('new-room-password');

  // 画面切り替え・入室・退出用要素
  const lobbyView = document.getElementById('lobby-view');
  const roomView = document.getElementById('room-view');
  const joinPanel = document.getElementById('join-room-panel');
  const joinTargetRoomName = document.getElementById('join-target-room-name');
  const joinForm = document.getElementById('join-room-form');
  const joinPasswordInput = document.getElementById('join-room-password');
  const joinSubmitBtn = document.getElementById('join-submit-btn');
  const joinCancelBtn = document.getElementById('join-cancel-btn');
  const activeRoomTitle = document.getElementById('active-room-title');
  const activeRoomMeta = document.getElementById('active-room-meta');
  const leaveRoomBtn = document.getElementById('leave-room-btn');
  const messageListEl = document.getElementById('message-list');
  const postForm = document.getElementById('post-message-form');
  const userNameInput = document.getElementById('chat-user-name');
  const commentInput = document.getElementById('chat-comment');
  const postBtn = document.getElementById('post-message-btn');

  // タブ固有の入室状態
  let selectedRoomForJoin = null;
  let currentRoom = null;
  let currentSeatToken = null;
  let lastMessageId = 0;
  let syncTimerId = null;
  const renderedMessageIds = new Set();

  function clearMessages() {
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
    infoBox.textContent = '';
    infoBox.classList.add('hidden');
  }

  function showError(msg) {
    infoBox.classList.add('hidden');
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function showInfo(msg) {
    errorBox.classList.add('hidden');
    infoBox.textContent = msg;
    infoBox.classList.remove('hidden');
  }

  function appendMessageSafe(msg) {
    if (!msg || typeof msg.id !== 'number') {
      return;
    }
    // すでに描画済みのIDはスキップ（履歴・新着・差分同期の重複除去）
    if (renderedMessageIds.has(msg.id)) {
      return;
    }
    if (renderedMessageIds.size === 0) {
      messageListEl.textContent = '';
    }
    renderedMessageIds.add(msg.id);
    if (msg.id > lastMessageId) {
      lastMessageId = msg.id;
    }

    const item = document.createElement('div');
    item.className = 'message-item';

    const header = document.createElement('div');
    header.className = 'message-header';
    const timeStr = new Date(msg.createdAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    header.textContent = `${msg.userName} （${timeStr}）`;

    const body = document.createElement('div');
    body.className = 'message-body';
    body.textContent = msg.comment;

    item.appendChild(header);
    item.appendChild(body);
    messageListEl.appendChild(item);
    messageListEl.scrollTop = messageListEl.scrollHeight;
  }

  function updateRoomMeta(room, activeCountOverride) {
    if (!room) return;
    const count = typeof activeCountOverride === 'number' ? activeCountOverride : room.activeCount;
    const expireTime = new Date(room.expiresAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    activeRoomMeta.textContent = `参加席数: ${count} / ${room.maxCapacity} 名 ｜ ルーム有効期限: ${expireTime} まで`;
  }

  function stopSyncTimer() {
    if (syncTimerId !== null) {
      clearInterval(syncTimerId);
      syncTimerId = null;
    }
  }

  function startSyncTimer() {
    stopSyncTimer();
    // 複数インスタンス跨ぎの補完差分同期 兼 生存確認（2秒間隔）
    syncTimerId = setInterval(async () => {
      if (!currentRoom || !currentSeatToken) return;
      try {
        const url = `/api/chat/v2/sync?seatToken=${encodeURIComponent(currentSeatToken)}&afterId=${lastMessageId}`;
        const res = await fetch(url);
        const json = await res.json();
        if (!res.ok || json.status !== 'success') {
          if (res.status === 401) {
            const msg = json.message || '入室資格の有効期限が切れました。再度入室してください。';
            exitToLobbyView();
            showError(msg);
            await fetchRooms();
          }
          return;
        }
        // 現在入室中のルームと一致するメッセージのみ反映
        if (currentRoom && json.data.roomId === currentRoom.id) {
          updateRoomMeta(currentRoom, json.data.activeCount);
          if (Array.isArray(json.data.messages)) {
            json.data.messages.forEach((m) => appendMessageSafe(m));
          }
        }
      } catch (_) {
        // 一時的な通信エラー時は次回サイクルで再試行
      }
    }, 2000);
  }

  function enterRoomView(room, seatToken, messages) {
    currentRoom = room;
    currentSeatToken = seatToken;
    selectedRoomForJoin = null;
    lastMessageId = 0;

    joinPasswordInput.value = '';
    joinPanel.classList.add('hidden');
    lobbyView.classList.add('hidden');
    roomView.classList.remove('hidden');

    activeRoomTitle.textContent = room.name;
    updateRoomMeta(room);

    messageListEl.textContent = '';
    renderedMessageIds.clear();
    if (Array.isArray(messages) && messages.length > 0) {
      messages.forEach((m) => appendMessageSafe(m));
    } else {
      const emptyNote = document.createElement('div');
      emptyNote.style.color = '#6b7280';
      emptyNote.textContent = 'まだメッセージはありません。';
      messageListEl.appendChild(emptyNote);
    }

    startSyncTimer();
  }

  function exitToLobbyView() {
    stopSyncTimer();
    currentRoom = null;
    currentSeatToken = null;
    lastMessageId = 0;
    messageListEl.textContent = '';
    renderedMessageIds.clear();
    roomView.classList.add('hidden');
    lobbyView.classList.remove('hidden');
  }

  function openJoinPanel(room) {
    clearMessages();
    selectedRoomForJoin = room;
    joinTargetRoomName.textContent = room.name;
    joinPasswordInput.value = '';
    joinPanel.classList.remove('hidden');
    joinPasswordInput.focus();
  }

  function renderRooms(rooms, maxRooms) {
    roomCountLabel.textContent = `${rooms.length} / ${maxRooms}`;
    roomListEl.textContent = '';

    if (rooms.length === 0) {
      emptyRoomsMsg.classList.remove('hidden');
    } else {
      emptyRoomsMsg.classList.add('hidden');
      rooms.forEach((room) => {
        const li = document.createElement('li');
        li.className = 'room-item';

        const infoDiv = document.createElement('div');
        const titleEl = document.createElement('strong');
        titleEl.textContent = room.name;

        const metaEl = document.createElement('div');
        metaEl.className = 'room-meta';
        const expireTime = new Date(room.expiresAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        });
        metaEl.textContent = `参加席数: ${room.activeCount} / ${room.maxCapacity} 名 ｜ 有効期限: ${expireTime} まで`;

        infoDiv.appendChild(titleEl);
        infoDiv.appendChild(metaEl);

        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        if (room.activeCount >= room.maxCapacity) {
          actionBtn.textContent = '満席（5/5）';
          actionBtn.className = 'btn-secondary';
        } else {
          actionBtn.textContent = '入室する';
        }
        actionBtn.addEventListener('click', () => openJoinPanel(room));

        li.appendChild(infoDiv);
        li.appendChild(actionBtn);
        roomListEl.appendChild(li);
      });
    }

    // 5部屋上限到達時は作成フォームのボタンを無効化案内
    if (rooms.length >= maxRooms) {
      createBtn.disabled = true;
      createBtn.textContent = 'ルーム上限（5部屋）に達しています';
    } else {
      createBtn.disabled = false;
      createBtn.textContent = 'ルームを作成する';
    }
  }

  async function fetchRooms() {
    try {
      const res = await fetch('/api/chat/v2/rooms');
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        showError(json.message || 'ルーム一覧の取得に失敗しました。');
        return;
      }
      renderRooms(json.data.rooms, json.data.maxRooms);
    } catch (err) {
      showError('サーバーと通信できません。ネットワーク状態を確認してください。');
    }
  }

  refreshBtn.addEventListener('click', () => {
    clearMessages();
    fetchRooms();
  });

  // 新規ルーム作成送信
  createForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMessages();

    const name = roomNameInput.value;
    const password = roomPasswordInput.value;

    createBtn.disabled = true;
    try {
      const res = await fetch('/api/chat/v2/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, password }),
      });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.message || 'ルームの作成に失敗しました。');
      }
      roomNameInput.value = '';
      roomPasswordInput.value = '';
      showInfo(`ルーム「${json.data.room.name}」を作成しました。`);
      await fetchRooms();
    } catch (err) {
      showError(err instanceof Error ? err.message : 'ルームの作成に失敗しました。');
    } finally {
      createBtn.disabled = false;
    }
  });

  // 入室モーダルキャンセル
  joinCancelBtn.addEventListener('click', () => {
    clearMessages();
    selectedRoomForJoin = null;
    joinPasswordInput.value = '';
    joinPanel.classList.add('hidden');
  });

  // パスワード照合・入室送信
  joinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMessages();

    if (!selectedRoomForJoin) {
      showError('入室するルームを選択してください。');
      return;
    }

    const password = joinPasswordInput.value;
    joinSubmitBtn.disabled = true;
    try {
      const res = await fetch(`/api/chat/v2/rooms/${selectedRoomForJoin.id}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.message || 'ルームへの入室に失敗しました。');
      }
      enterRoomView(json.data.room, json.data.seatToken, json.data.messages);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'ルームへの入室に失敗しました。');
    } finally {
      joinSubmitBtn.disabled = false;
    }
  });

  // ルーム一覧へ戻る（席解放・表示リセット）
  leaveRoomBtn.addEventListener('click', async () => {
    clearMessages();
    const tokenToRelease = currentSeatToken;
    exitToLobbyView();

    if (tokenToRelease) {
      try {
        await fetch('/api/chat/v2/leave', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seatToken: tokenToRelease }),
        });
      } catch (_) {
        // 通信失敗時も2分後に自動回収される
      }
    }
    await fetchRooms();
  });

  // メッセージ送信（保存先行：DB保存成功後に画面反映＆他参加者へ同期）
  postForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMessages();

    if (!currentRoom || !currentSeatToken) {
      showError('ルームに入室していません。');
      return;
    }

    const userName = userNameInput.value;
    const comment = commentInput.value;

    postBtn.disabled = true;
    try {
      const res = await fetch('/api/chat/v2/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seatToken: currentSeatToken, userName, comment }),
      });
      const json = await res.json();
      if (!res.ok || json.status !== 'success') {
        throw new Error(json.message || 'メッセージの送信に失敗しました。');
      }
      appendMessageSafe(json.data.message);
      commentInput.value = '';
    } catch (err) {
      showError(err instanceof Error ? err.message : 'メッセージの送信に失敗しました。');
    } finally {
      postBtn.disabled = false;
    }
  });

  // ブラウザタブ閉鎖・リロード時の席解放（sendBeacon）
  window.addEventListener('pagehide', () => {
    if (currentSeatToken) {
      const url = `/api/chat/v2/leave?seatToken=${encodeURIComponent(currentSeatToken)}`;
      navigator.sendBeacon(url);
    }
  });

  // 初期一覧読み込み
  fetchRooms();
});