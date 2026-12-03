-- CHT Drift Judge – the camera when following other cars (0.5.2). The client: „a spectate néha bugos, a kamera
-- megakad, és nem lehet visszacsatlakozni a nézetre”. What could get it stuck, and what this does about it:
--   * a focus asked in the free (F7) / track / replay camera does nothing visible – the program first switches
--     to a car camera, and checks a moment later that the camera really went there (3 tries, then it says so);
--   * the followed car left or reconnected (the car on that slot is gone, the camera stays on nothing): after a
--     second the camera goes to the same driver's new car, or – if they are not back – to the own car;
--   * a camera that flickers for a few frames onto another car aborted the watched run: the judged car changes
--     only if the new one stays for half a second (CHT_DriftJudge.lua);
--   * always a way back: „Vissza a saját autómhoz” (Élő fül, Versenyzők fül, Verseny fül) and Ctrl+Shift+V.
-- Manual camera changes are never fought: the program only acts on its own focus or on a car that is gone.

local callable = require('src/fn').callable

local Cam = {}
Cam.clockFn = nil
Cam.follow = nil      -- { name, index } the driver followed with the program's buttons / the auto camera
Cam.pending = nil     -- { index, tries, nextAt } a focus not confirmed yet
Cam.goneSince = nil
Cam.retryEvery, Cam.maxTries, Cam.goneWait = 0.4, 3, 1.0
local function clock() return (Cam.clockFn or os.clock)() end
local app = nil

function Cam.init(a) app = a end

local function sim()
  local ok, s = pcall(ac.getSim)
  return ok and s or nil
end
local function connected(i)
  if i == nil or i < 0 then return false end
  local ok, c = pcall(ac.getCar, i)
  return ok and c ~= nil and c.isConnected ~= false
end
local function nameOf(i)
  local ok, n = pcall(ac.getDriverName, i)
  return ok and n and tostring(n) or nil
end
local function status(text, col)
  if app and app.status then app.status(text, col or rgbm(0.3, 0.85, 1.0, 1), 8) end
end

-- the free (F7), track, helicopter, start cameras: a car focus there is not seen
function Cam.offCar(mode)
  local M = ac.CameraMode
  if type(M) ~= 'table' or mode == nil then return false end
  return mode == M.Free or mode == M.Track or mode == M.Helicopter or mode == M.Start or mode == M.ImageGeneratorCamera
end

local function toCarCamera(own)
  local s = sim()
  if s and Cam.offCar(s.cameraMode) and callable(ac.setCurrentCamera) and type(ac.CameraMode) == 'table' then
    pcall(ac.setCurrentCamera, own and ac.CameraMode.Cockpit or ac.CameraMode.Drivable)
  end
end

local function doFocus(idx)
  if not callable(ac.focusCar) then return false end
  local ok, r = pcall(ac.focusCar, idx)
  return ok and r ~= false
end

-- Follows car idx (a judge / broadcaster / spectator). why: shown in the status line (nil = quiet).
function Cam.focus(idx, why)
  if idx == nil then return false end
  if idx ~= 0 and not connected(idx) then
    status('A kamera nem vált: az autó nincs fent a szerveren.', rgbm(1, 0.62, 0.22, 1))
    return false
  end
  toCarCamera(idx == 0)
  local ok = doFocus(idx)
  Cam.pending = { index = idx, tries = 1, nextAt = clock() + Cam.retryEvery }
  Cam.follow = idx ~= 0 and { name = nameOf(idx), index = idx } or nil
  Cam.goneSince = nil
  if why then status(why) end
  return ok
end

-- Back to the own car (the pilot's view).
function Cam.own()
  return Cam.focus(0, 'Kamera: vissza a saját autódra.')
end

-- Is the camera on someone else's car?
function Cam.onOther()
  local s = sim()
  local f = s and tonumber(s.focusedCar) or 0
  return f ~= 0
end

-- Every frame.
function Cam.update()
  local s = sim()
  if not s then return end
  local t = clock()
  local f = tonumber(s.focusedCar) or -1
  -- the focus the program asked for has not happened: again (in a car camera), then say so
  local p = Cam.pending
  if p and t >= p.nextAt then
    if f == p.index then
      Cam.pending = nil
    elseif p.tries >= Cam.maxTries then
      Cam.pending = nil
      status('A kamera nem tudott átváltani. Válts kézzel, vagy: „Vissza a saját autómhoz” (Ctrl+Shift+V).', rgbm(1, 0.62, 0.22, 1))
    else
      p.tries, p.nextAt = p.tries + 1, t + Cam.retryEvery
      toCarCamera(p.index == 0)
      doFocus(p.index)
    end
  end
  -- watchdog: the camera is on a car that is gone (left the server / reconnected)
  if app and app.settings and app.settings.ui and app.settings.ui.cameraWatchdog == false then return end
  if f > 0 and not connected(f) then
    Cam.goneSince = Cam.goneSince or t
    if t - Cam.goneSince >= Cam.goneWait then
      Cam.goneSince = nil
      local fl = Cam.follow
      local again = nil
      if fl and fl.name and app and app.event and app.event.carOf then again = app.event.carOf(fl.name) end
      if again and again ~= f and again ~= 0 and connected(again) then
        Cam.focus(again, string.format('Kamera: %s újra fent van – a kamera követi.', tostring(fl.name)))
      else
        Cam.focus(0, 'Kamera: a követett autó lement a szerverről – vissza a saját autódra.')
      end
    end
  else
    Cam.goneSince = nil
  end
end

function Cam._reset() Cam.follow, Cam.pending, Cam.goneSince = nil, nil, nil end

return Cam
