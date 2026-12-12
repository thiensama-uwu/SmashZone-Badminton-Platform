import { useEffect, useRef, useState } from "react";
import { adminUsersApi, walletApi } from "../../api/index";
const money = (n) =>
  new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND" }).format(
    n || 0,
  );
export default function AdminWalletPage() {
  const [system, setSystem] = useState(null),
    [users, setUsers] = useState([]),
    [search, setSearch] = useState(""),
    [userId, setUserId] = useState("");
  const [amount, setAmount] = useState("50000"),
    [note, setNote] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [loadingUsers, setLoadingUsers] = useState(true),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0);
  const action = useRef(false),
    intent = useRef(null);
  useEffect(() => {
    let active = true,
      pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const data = await walletApi.system();
        if (active) setSystem(data);
      } catch (err) {
        if (active) setError(err.message || "Không tải được số dư hệ thống.");
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [reload]);
  useEffect(() => {
    let active = true;
    setLoadingUsers(true);
    const timer = setTimeout(
      () =>
        adminUsersApi
          .list({ search, limit: 100 })
          .then((data) => {
            if (active) {
              const items = data.items || [];
              setUsers(items);
              setUserId((current) =>
                items.some((u) => u.id === current)
                  ? current
                  : items.find((u) => u.roles?.includes("customer"))?.id ||
                    items[0]?.id ||
                    "",
              );
            }
          })
          .catch((err) => {
            if (active)
              setError(err.message || "Không tải được danh sách người dùng.");
          })
          .finally(() => {
            if (active) setLoadingUsers(false);
          }),
      200,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search]);
  const submit = async (event) => {
    event.preventDefault();
    if (action.current) return;
    setError("");
    setNotice("");
    const value = Number(amount);
    if (!userId || !Number.isSafeInteger(value) || value <= 0) {
      setError("Vui lòng chọn người nhận và nhập số tiền nguyên dương.");
      return;
    }
    const body = { userId, amount: value, note: note.trim() || undefined },
      bodyKey = JSON.stringify(body);
    if (intent.current?.bodyKey !== bodyKey)
      intent.current = { bodyKey, key: crypto.randomUUID() };
    action.current = true;
    setBusy(true);
    try {
      const result = await walletApi.topUp(body, intent.current.key);
      const name =
        users.find((u) => u.id === userId)?.fullName ||
        users.find((u) => u.id === userId)?.email ||
        "người dùng";
      setNotice(
        `Đã nạp ${money(value)} cho ${name}. Số dư mới: ${money(result.wallet.balance)}.`,
      );
      intent.current = null;
      setReload((v) => v + 1);
    } catch (err) {
      setError(err.message || "Chưa nạp được tiền. Vui lòng thử lại.");
    } finally {
      action.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="max-w-4xl mx-auto space-y-5 text-on-surface">
      <h1 className="text-xl font-bold">Số dư và nạp tiền demo</h1>
      <section className="bg-primary text-white rounded-2xl p-6">
        <p className="text-sm">Số dư nhận chung của hệ thống</p>
        <p className="text-3xl font-bold mt-2" data-testid="system-balance">
          {system ? money(system.balance) : "Đang tải..."}
        </p>
        <p className="text-sm mt-3 opacity-90">
          Nhận tiền đặt sân và chi hoàn tiền. Tiền admin nạp cho khách được ghi
          riêng.
        </p>
      </section>
      {error && (
        <p role="alert" className="bg-red-50 text-error rounded-xl p-3">
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="bg-emerald-50 text-emerald-800 rounded-xl p-3"
        >
          {notice}
        </p>
      )}
      <form
        onSubmit={submit}
        className="bg-surface-lowest rounded-2xl p-5 shadow-sm space-y-4"
      >
        <h2 className="font-bold">Nạp tiền cho người dùng</h2>
        <div>
          <label htmlFor="wallet-user-search" className="block text-sm mb-1">
            Tìm người dùng theo email
          </label>
          <input
            id="wallet-user-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            disabled={busy}
            className="w-full border border-outline-variant/30 bg-surface-low rounded-lg p-2"
            placeholder="Nhập email..."
          />
        </div>
        <div>
          <label htmlFor="wallet-recipient" className="block text-sm mb-1">
            Người nhận
          </label>
          <select
            id="wallet-recipient"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            disabled={busy || loadingUsers}
            required
            className="w-full border border-outline-variant/30 bg-surface-low rounded-lg p-2"
          >
            <option value="">
              {loadingUsers ? "Đang tìm người dùng..." : "Chọn người nhận"}
            </option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.fullName || user.email} — {user.email}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="wallet-amount" className="block text-sm mb-1">
            Số tiền nạp (đ)
          </label>
          <input
            id="wallet-amount"
            type="number"
            min="1"
            max="100000000"
            step="1"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={busy}
            required
            className="w-full border border-outline-variant/30 bg-surface-low rounded-lg p-2"
          />
        </div>
        <div>
          <label htmlFor="wallet-note" className="block text-sm mb-1">
            Ghi chú
          </label>
          <input
            id="wallet-note"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            disabled={busy}
            className="w-full border border-outline-variant/30 bg-surface-low rounded-lg p-2"
          />
        </div>
        <button
          type="submit"
          disabled={busy || loadingUsers || !userId}
          className="bg-primary text-white px-5 py-3 rounded-xl font-semibold disabled:opacity-50"
        >
          {busy ? "Đang nạp tiền..." : "Nạp tiền"}
        </button>
      </form>
      <section className="bg-surface-lowest rounded-2xl p-5 shadow-sm">
        <div className="flex justify-between items-center mb-4">
          <h2 className="font-bold">Giao dịch nhận và hoàn tiền</h2>
          <button
            type="button"
            onClick={() => setReload((v) => v + 1)}
            className="text-sm text-primary"
          >
            Làm mới
          </button>
        </div>
        {system?.transfers.length ? (
          <ul className="divide-y divide-outline-variant/20">
            {system.transfers.map((item) => (
              <li key={item.id} className="py-3 flex justify-between gap-4">
                <div>
                  <p className="text-sm font-medium">
                    {item.toWalletId === "system"
                      ? "Nhận tiền đặt sân"
                      : "Hoàn tiền đặt sân"}
                  </p>
                  <p className="text-xs text-on-surface-variant mt-1">
                    {new Date(item.createdAt).toLocaleString("vi-VN")}
                  </p>
                </div>
                <strong
                  className={
                    item.toWalletId === "system"
                      ? "text-emerald-600"
                      : "text-error"
                  }
                >
                  {item.toWalletId === "system" ? "+" : "−"}
                  {money(item.amount)}
                </strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-on-surface-variant">Chưa có giao dịch.</p>
        )}
      </section>
    </div>
  );
}
