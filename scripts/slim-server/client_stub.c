/* Замена voice-changer-native-client.exe (Electron, ~200 МБ вместе с Chromium).
 * Сервер MMVCServerSIO запускает клиент и ждёт его завершения: если клиента нет,
 * главный процесс выходит раньше, чем поднимется веб-сервер. Эта программа
 * ничего не показывает и живёт, пока жив запустивший её процесс. */
#include <windows.h>
#include <tlhelp32.h>

int main(void) {
    DWORD self = GetCurrentProcessId(), parent = 0;
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    PROCESSENTRY32 e;
    e.dwSize = sizeof e;
    if (snap != INVALID_HANDLE_VALUE) {
        if (Process32First(snap, &e)) do {
            if (e.th32ProcessID == self) { parent = e.th32ParentProcessID; break; }
        } while (Process32Next(snap, &e));
        CloseHandle(snap);
    }
    HANDLE h = parent ? OpenProcess(SYNCHRONIZE, FALSE, parent) : NULL;
    if (h) WaitForSingleObject(h, INFINITE);
    else Sleep(INFINITE);
    return 0;
}
