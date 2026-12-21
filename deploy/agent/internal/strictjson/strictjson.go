// Package strictjson decodes JSON from sources the agent does not trust.
// Unknown or differently cased members, duplicate names, trailing data,
// invalid UTF-8 and wrong types all fail. Required members are pointer
// fields; Required reports the first one that is missing or null.
package strictjson

import (
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"fmt"
	"reflect"
	"strings"
)

// Unmarshal decodes b into v strictly.
func Unmarshal(b []byte, v any) error {
	return json.Unmarshal(b, v,
		json.RejectUnknownMembers(true),
		json.MatchCaseInsensitiveNames(false),
		jsontext.AllowDuplicateNames(false),
		jsontext.AllowInvalidUTF8(false),
	)
}

// Required returns an error naming the first nil pointer field of the
// struct v points to, looking into nested structs. Fields tagged
// `optional:"true"` may be nil.
func Required(v any) error {
	return required(reflect.ValueOf(v), "")
}

func required(v reflect.Value, prefix string) error {
	for v.Kind() == reflect.Pointer {
		if v.IsNil() {
			return nil
		}
		v = v.Elem()
	}
	if v.Kind() != reflect.Struct {
		return nil
	}
	t := v.Type()
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		name := strings.Split(f.Tag.Get("json"), ",")[0]
		if name == "" {
			name = f.Name
		}
		fv := v.Field(i)
		if f.Type.Kind() == reflect.Pointer {
			if fv.IsNil() {
				if f.Tag.Get("optional") == "true" {
					continue
				}
				return fmt.Errorf("member %q is missing", prefix+name)
			}
			if err := required(fv, prefix+name+"."); err != nil {
				return err
			}
		} else if f.Type.Kind() == reflect.Struct {
			if err := required(fv, prefix+name+"."); err != nil {
				return err
			}
		}
	}
	return nil
}
