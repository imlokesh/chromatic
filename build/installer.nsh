!include "LogicLib.nsh"
!include "WordFunc.nsh"
!include "WinMessages.nsh"
!ifndef CLI_PATH_KEY
  !define CLI_PATH_KEY "Environment"
!endif
; Adds (+) or removes (-) the command line folder in this user's PATH, leaving other entries alone.
; A PATH that cannot be read, or is near NSIS's string limit, is left unchanged rather than cut short.
!macro chromaticPath SIGN
  Push $0
  Push $1
  ClearErrors
  ReadRegStr $0 HKCU "${CLI_PATH_KEY}" "Path"
  ${If} ${Errors}
    ; Tell a missing PATH, which can be created, from one that could not be read.
    StrCpy $0 0
    ${Do}
      ClearErrors
      EnumRegValue $1 HKCU "${CLI_PATH_KEY}" $0
      ${If} ${Errors}
        StrCpy $0 ""
        ClearErrors
        ${Break}
      ${EndIf}
      ${If} $1 == "Path"
      ${OrIf} $0 > 5000
        SetErrors
        ${Break}
      ${EndIf}
      IntOp $0 $0 + 1
    ${Loop}
  ${EndIf}
  ${IfNot} ${Errors}
    StrLen $1 $0
    ${If} $1 < 7000
      ${WordAdd} "$0" ";" "${SIGN}$INSTDIR\bin" $1
      ${If} $0 != $1
        WriteRegExpandStr HKCU "${CLI_PATH_KEY}" "Path" "$1"
        SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend
!macro customInstall
  WriteRegStr HKCU "Software\Classes\Chromatic.Profile" "" "Chromatic profile"
  WriteRegStr HKCU "Software\Classes\Chromatic.Profile\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr HKCU "Software\Classes\Chromatic.Profile\shell" "" "open"
  WriteRegStr HKCU "Software\Classes\Chromatic.Profile\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --open "%1"'
  WriteRegStr HKCU "Software\Classes\Chromatic.Profile\shell\edit" "" "Edit profile"
  WriteRegStr HKCU "Software\Classes\Chromatic.Profile\shell\edit\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --edit "%1"'
  WriteRegStr HKCU "Software\Classes\.chromatic" "" "Chromatic.Profile"
  !insertmacro chromaticPath "+"
!macroend
!macro customUnInstall
  ReadRegStr $0 HKCU "Software\Classes\.chromatic" ""
  StrCmp $0 "Chromatic.Profile" 0 +2
  DeleteRegKey HKCU "Software\Classes\.chromatic"
  DeleteRegKey HKCU "Software\Classes\Chromatic.Profile"
!macroend
; Runs after the files are gone. A failed update puts them back and stops before this section,
; so the command keeps working.
!macro customUnInstallSection
  Section "-un.ChromaticPath"
    !insertmacro chromaticPath "-"
  SectionEnd
!macroend
